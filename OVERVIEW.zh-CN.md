Agent Policies（Agent 策略注入）用于按 Provider、工作区路径与主/子会话层级向 Paseo Agent 动态注入可组合的行为策略与绑定 Profile 的委托规则，不污染聊天气泡，也不会干扰 Agent 原生的内置并发子 Agent。

## 工作原理

每当交互式 Agent 会话创建、恢复或重新打开时，插件通过 `agent.open.before` 钩子按优先级评估已配置的策略列表（匹配 Provider、工作目录过滤规则、`root-only / subagents-only / all` 会话角色，以及新建会话时的输入框覆盖开关）。命中的策略支持两种投递时机：

- **启动常驻（`always`，默认）**：在服务端完成模板渲染后拼装为 `<paseo-agent-policies>` 块追加到会话启动 System Prompt。
- **按需 Hook 注入（`on-demand`，0 启动字节）**：会话启动时不向 System Prompt 写入任何内容。插件会自动在本机独立目录 `~/.gemini/config/plugins/paseo-agent-policies/` 下发并维护伴生 Antigravity Hook 插件（`SessionStart` + `PreToolUse` + `PostToolUse` + `PreInvocation` + `Stop`，不修改共享 `~/.gemini/config/hooks.json`），将服务端预渲染好的策略 bundle 路径通过 `PASEO_AGENT_POLICIES_SESSION_FILE` 注入 `agy acp`。仅当模型通过 `read_file` / `view_file` 读取匹配路径的技能/文件，或本轮用户输入命中触发规则（纯英文词与斜杠命令自动遵守词边界匹配，避免子串误触发）时，才在单场对话中自动注入 1 次；顶层会话原子锁会自动隔离 `agy` 内置 `invoke_subagent` 子会话，同时在 Paseo 托管的 Antigravity 顶层会话中通过 `PreToolUse` 单轨互斥护栏阻止同轮混调 Paseo `create_agent`（默认 `subscribe: true`）与锁回合的原生异步工具（`invoke_subagent` / `run_workflow` / `swarm` `add`），终端裸跑 `agy` 则直接毫秒级空返回。

策略模板支持三类占位符：

- `{{profile:<槽位>}}`：在服务端读取当前主机已配置的 Paseo Profile（优先按 Profile ID 精确匹配，跨主机同步时自动按 Profile 名称兜底匹配），预先展开为单条完整 `create_agent` JSON 对象参数模板（确保 `settings` 以 JSON Object 传递）及可选的 Profile `notes`（角色说明），并在目标 Provider 或 Pi 子服务商凭据未就绪时输出前置告警，省去模型额外调用 `list_profiles` 或白烧长提示词。
- `{{var:<变量名>}}`：将常改的耗时场景清单、附加约束拆分为独立可编辑变量，无需频繁改动主模板结构。
- `{{agent.provider}}`、`{{agent.cwd}}`、`{{agent.workspaceId}}`、`{{agent.id}}`：注入当前会话上下文信息。

插件内置 5 套去模型化的角色预设，方便按职责绑定不同 Paseo Profile：默认启用的「耗时监控委托（防打断）」（`delegate-long-monitors` / `{{profile:monitor}}`）面向 `better-paseo-antigravity`、`better-paseo-antigravity-custom` 与 `antigravity` 顶层主 Agent，完整保留内置 `invoke_subagent` / `run_workflow` 与常规短命令，将外部阻塞等待按预估耗时（ETA）首轮等待、分档低频与超 ETA 退避、优先原生可打断等待（如 Codex `clock.sleep`）委托给独立子 Agent 并立即 `end_turn`；「杂活与批量任务分流」（`delegate-routine-chores` / `{{profile:chore}}`）用于将高噪音只读日志排查、完整测试矩阵定位、外部调研与跨仓盘点分流给独立子 Agent；「独立只读审查与诊断」（`delegate-independent-review` / `{{profile:reviewer}}`）提供低打扰的跨模型只读 Code Review 与根因诊断；「pstack / poteto-mode 按需跨模型路由」（`pstack-paseo-routing`，默认 `on-demand` 模式，平时 0 字节，在用到 `poteto-mode`、`arena`、`interrogate` 或 `thermos` 时自动注入后端独立 worktree 委派与跨模型评审席位配置，兼容任意主会话模型如 Gemini 4 Neon / Carbon）；以及「通用行为与工作区策略」（`custom-behavior-policy`）。

对于**已经打开的老会话**，输入框工具栏的 `策略 (Policies)` 控件会同时展示当前会话已生效的常驻策略、按需待命策略与本轮手动挂载数，并可通过该控件、输入框 `+ → Agent 策略规则` 附件源或斜杠命令 `/policies <策略ID>` 将任意策略实时渲染后挂入当前轮次。

## 配置说明

插件要求服务端 Daemon 与各端 App 版本不低于 Paseo 0.18.0，无需外部账号或第三方工具，支持 macOS、Linux、Windows 及移动端界面。

可在 **Settings → Plugins → Agent 策略注入**（或通过命令面板 / `/policies` 打开全屏策略工作台）管理策略开关、切换「启动常驻 / 按需 Hook」注入时机、查看或一键修复本机 Antigravity Hook 状态、下拉绑定 Profile、修改场景变量，并通过底部「实时注入效果预览」同时核对启动常驻与按需 Hook 的实际渲染文本。

## 数据读写与边界限制

- **分层配置与运行时目录（兼顾多机同步与单机定制）**：
  - **跨机共享基线层**：保存在 Paseo 标准插件设置目录（`$PASEO_HOME/plugin-settings/paseo-agent-policies/`），可直接配合 `paseo-fleet-sync` 在多台主机间自动同步策略模板、注入时机与默认触发规则。
  - **本机专属覆盖层**：保存在同步目录之外的 `~/.config/paseo/agent-policies.local.json`（遵循 `XDG_CONFIG_HOME`）。每台机器可独立覆盖总开关、单条策略开关、`{{profile:<槽位>}}` 绑定、`{{var:<变量>}}`、工作区目录过滤或本机 Hook 自动安装开关，零 Git 冲突。生效优先级为：`单会话 Composer 覆盖 > 本机专属覆盖 > 跨机共享基线`。
  - **按需 Hook 与会话缓存**：伴生 Hook 位于 `~/.gemini/config/plugins/paseo-agent-policies/`，单会话预渲染 bundle 与 `.meta.json` 活跃会话快照位于 `~/.cache/paseo-agent-policies/sessions/`（遵循 `XDG_CACHE_HOME`），支持插件重载或升级后自动恢复活跃会话跟踪，策略编辑保存时实时热刷新活跃会话 bundle，会话归档或超过 14 天自动清理。
- **读取范围**：仅在本机 Daemon 内读取 `agentProfiles`、Provider 可用性快照、活跃会话元数据、`~/.pi/agent/auth.json` 顶层键名存在性（不读取或传输任何密钥值），以及检查 `~/.gemini/config/plugins/` 与 `~/.agents/skills/` 目录存在性以在策略工作台提示缺失依赖（引导通过 Fleet Sync 同步），不发起任何外部网络请求。
- **已知边界**：`on-demand` 按需 Hook 适用于 Antigravity 系列 Provider（`antigravity`、`better-paseo-antigravity`、`better-paseo-antigravity-custom`）；其他 Provider 如需临时使用按需策略，可在新建会话输入框中将其切为强制开启，或通过 `+` 附件源 / `/policies <策略ID>` 单轮挂载。每个主机最多支持配置 64 条策略。

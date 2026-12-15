Agent Policies（Agent 策略注入）用于按 Provider、工作区路径与主/子会话层级向 Paseo Agent 动态注入可组合的行为策略与绑定 Profile 的委托规则，不污染聊天气泡，也不会干扰 Agent 原生的内置并发子 Agent。

## 工作原理

每当交互式 Agent 会话创建、恢复或重新打开时，插件通过 `agent.open.before` 钩子按优先级评估已配置的策略列表（匹配 Provider、工作目录过滤规则、`root-only / subagents-only / all` 会话角色，以及新建会话时的输入框覆盖开关）。命中的策略在服务端完成模板渲染后拼装为 `<paseo-agent-policies>` 块追加到 System Prompt。

策略模板支持三类占位符：

- `{{profile:<槽位>}}`：在服务端读取当前主机已配置的 Paseo Profile（优先按 Profile ID 精确匹配，跨主机同步时自动按 Profile 名称兜底匹配），预先展开为可直接传给 `create_agent` 的 `provider`、`settings`、`notifyOnFinish: true` 参数以及可选的 Profile `notes`（角色说明），省去模型额外调用 `list_profiles`。
- `{{var:<变量名>}}`：将常改的耗时场景清单、附加约束拆分为独立可编辑变量，无需频繁改动主模板结构。
- `{{agent.provider}}`、`{{agent.cwd}}`、`{{agent.workspaceId}}`、`{{agent.id}}`：注入当前会话上下文信息。

插件内置 4 套去模型化的角色预设，方便按职责绑定不同 Paseo Profile：默认启用的「耗时监控委托（防打断）」（`delegate-long-monitors` / `{{profile:monitor}}`）面向 `better-paseo-antigravity`、`better-paseo-antigravity-custom` 与 `antigravity` 顶层主 Agent，完整保留内置 `invoke_subagent` / `run_workflow` 与常规短命令，将外部阻塞等待按预估耗时（ETA）首轮等待、分档低频与超 ETA 退避、优先原生可打断等待（如 Codex `clock.sleep`）委托给独立子 Agent 并立即 `end_turn`；「杂活与批量任务分流」（`delegate-routine-chores` / `{{profile:chore}}`）用于将高噪音只读日志排查、完整测试矩阵定位、外部调研与跨仓盘点分流给独立子 Agent；「独立只读审查与诊断」（`delegate-independent-review` / `{{profile:reviewer}}`）提供低打扰的跨模型只读 Code Review 与根因诊断；以及「通用行为与工作区策略」（`custom-behavior-policy`）。所有委托预设均通过 `root-only` 杜绝子 Agent 递归套娃。

对于**已经打开的老会话**，输入框工具栏的 `策略 (Policies)` 控件会同时展示当前会话已匹配的自动注入策略与本轮手动挂载数，并可通过该控件、输入框 `+ → Agent 策略规则` 附件源或斜杠命令 `/policies <策略ID>` 将任意策略实时渲染后挂入当前轮次。

## 配置说明

插件要求服务端 Daemon 与各端 App 版本不低于 Paseo 0.18.0，无需外部账号或第三方工具，支持 macOS、Linux、Windows 及移动端界面。

可在 **Settings → Plugins → Agent 策略注入**（或通过命令面板 / `/policies` 打开策略工作台）管理策略开关、下拉绑定 Profile、修改场景变量，并通过底部「实时注入效果预览」核对任意 Provider 与工作区下的实际渲染文本。

## 数据读写与边界限制

- **双层配置存储（兼顾多机同步与单机定制）**：
  - **跨机共享基线层**：保存在 Paseo 标准插件设置目录（`$PASEO_HOME/plugin-settings/paseo-agent-policies/`），可直接配合 `paseo-fleet-sync` 在多台主机间自动同步策略模板与默认规则。
  - **本机专属覆盖层**：保存在同步目录之外的 `~/.config/paseo/agent-policies.local.json`（遵循 `XDG_CONFIG_HOME`）。每台机器可独立覆盖总开关、单条策略开关、`{{profile:<槽位>}}` 绑定、`{{var:<变量>}}` 或工作区目录过滤，完全不改动同步文件、零 Git 冲突。生效优先级为：`单会话 Composer 覆盖 > 本机专属覆盖 > 跨机共享基线`。
- **读取范围**：仅在本机 Daemon 内读取 `agentProfiles` 与 Provider 列表用于下拉选择和模板预展开，不发起任何外部网络请求。
- **已知边界**：`agent.open.before` 仅在会话打开或重开时计算 System Prompt；对已打开的活跃会话如需在本轮临时追加新策略，请使用输入框 `策略` 控件、`+` 附件源或 `/policies <策略ID>` 单轮挂载。每个主机最多支持配置 64 条策略。

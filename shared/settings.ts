import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const policyLanguageSchema = z.enum(["auto", "en", "zh-CN"]);
export type PolicyLanguage = z.output<typeof policyLanguageSchema>;

export const policyAgentRoleSchema = z.enum(["root-only", "subagents-only", "all"]);
export type PolicyAgentRole = z.output<typeof policyAgentRoleSchema>;

export const policyProfileRefSchema = z.object({
  /** Paseo profile ID when selected from current host; optional across synced hosts. */
  id: z.string().max(200).default(""),
  /** Paseo profile display name; used for cross-host fallback resolution (e.g. Fleet Sync). */
  name: z.string().max(200).default(""),
});
export type PolicyProfileRef = z.output<typeof policyProfileRefSchema>;

export const policyScopeSchema = z.object({
  /**
   * Provider IDs this policy applies to (case-insensitive).
   * Empty array or `["*"]` applies to all providers.
   */
  providers: z.array(z.string().trim().min(1).max(120)).max(32).default(["*"]),
  /**
   * Optional workspace directory filters (globs like `*afu-memory*`, path prefixes, or `!exclude`).
   * Empty array applies to all workspaces.
   */
  workspacePatterns: z.array(z.string().trim().min(1).max(400)).max(32).default([]),
  /**
   * Agent hierarchy scope:
   * - `root-only` (default): only top-level interactive sessions (prevents recursive delegation in child subagents)
   * - `subagents-only`: only Paseo child subagents (`paseo.parent-agent-id` present)
   * - `all`: both root and child subagents
   */
  agentRole: policyAgentRoleSchema.default("root-only"),
  /** Offer this policy in the Composer quick-control for per-session override or mid-session attachment. */
  composerControl: z.boolean().default(true),
});
export type PolicyScope = z.output<typeof policyScopeSchema>;

export const policyBindingsSchema = z.object({
  /** Named Paseo Profile slots referenced via `{{profile:<slot>}}` in `template`. */
  profiles: z.record(z.string().min(1).max(64), policyProfileRefSchema).default({}),
  /** Named text variables referenced via `{{var:<key>}}` in `template`. */
  vars: z.record(z.string().min(1).max(64), z.string().max(32000)).default({}),
});
export type PolicyBindings = z.output<typeof policyBindingsSchema>;

export const policyDeliveryModeSchema = z.enum(["always", "on-demand"]);
export type PolicyDeliveryMode = z.output<typeof policyDeliveryModeSchema>;

export const policyDeliverySchema = z.object({
  mode: policyDeliveryModeSchema.default("always"),
  filePatterns: z.array(z.string().trim().min(1).max(400)).max(64).default([]),
  promptPatterns: z.array(z.string().trim().min(1).max(300)).max(64).default([]),
});
export type PolicyDelivery = z.output<typeof policyDeliverySchema>;

export const policyRuleSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9_-]*$/i, "Policy ID must contain only letters, digits, '-' or '_'"),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(600).default(""),
  enabled: z.boolean().default(true),
  /** Lower numbers are injected earlier when multiple policies match. */
  priority: z.number().int().min(-1000).max(10000).default(100),
  delivery: policyDeliverySchema.default({ mode: "always", filePatterns: [], promptPatterns: [] }),
  scope: policyScopeSchema.default({
    providers: ["*"],
    workspacePatterns: [],
    agentRole: "root-only",
    composerControl: true,
  }),
  bindings: policyBindingsSchema.default({
    profiles: {},
    vars: {},
  }),
  template: z.string().min(1).max(64000),
});
export type PolicyRule = z.output<typeof policyRuleSchema>;

export const DEFAULT_DELEGATED_SCENES = [
  "- Dataphin / ODPS / 大数据 SQL 与补数据提交后的异步执行监控与结果等待",
  "- 远端 GPU / Colab / 模型训练 / 视频渲染或长耗时批处理脚本的进度守候与日志盯梢",
  "- CI / GitHub Actions / 镜像构建与部署流水线的完成等待",
  "- 任何预计耗时超过 2–3 分钟的外部执行或等待（含远端 GPU / Colab / SSH 任务、长链路构建，以及并行开启的第 2/3 路任务或试错重跑）",
].join("\n");

export const DEFAULT_MONITOR_CONSTRAINTS = [
  "- 监控子 Agent 仅负责只读状态查询、日志轮询与终态结果汇总，严禁修改主工作区业务源码或执行破坏性 Git 操作。",
  "- **远端后台化后立即逐路分派**：先在远端后台启动拿到任务标识（ID / PID / 日志路径）再立即委派监控，或将提交与轮询一并交给监控子 Agent；多路并行远端任务（如同时开多台 GPU 实例）须逐路各派独立监控子 Agent 并行跟踪，不以 `run_command` 挂等超过 2–3 分钟的远端执行。",
  "- **按 ETA 设首轮等待、分档间隔与超 ETA 退避（禁止一刀切高频轮询）**：主 Agent 必须在 `initialPrompt` 中给出预估耗时（ETA）与首轮等待时长；确认任务已正常启动后，**先等待预估耗时的 50%–70%** 再做首次状态检查，后续按总耗时分档轮询：短任务（2–15 分钟）每 2–3 分钟；中等任务（15–60 分钟）每 5–10 分钟；长任务（1–3 小时+，如多日补数据/训练）每 10–15 分钟，仅在临近完成时适当加密。若**超过初始 ETA 仍未进入终态**（如分配到慢速节点或队列排队），自动把轮询间隔升一档降频（如 2 分钟 → 5 分钟、5 分钟 → 10 分钟），避免固定短间隔干耗。",
  "- **按运行时选等待方式且严禁切后台早退（减少 LLM 唤醒与空转）**：若监控子 Agent 具备**原生可打断等待工具**（如 Codex 的 `clock.sleep`），优先采用「`clock.sleep(等待毫秒)` → 单次只读查询」循环，避免把长耗时 `sleep` 塞进单条 shell 循环导致每 60 秒一次 `write_stdin` 空轮询；仅在无原生等待工具时才回退到单条本地同步循环脚本。无论哪种方式，监控子 Agent **严禁**切后台早退（必须在本回合守到全部终态、失败或超时后再结束以触发 `notifyOnFinish`）；若主动调用 `send_agent_prompt` 严禁传入 `activeTurnBehavior: \"interrupt\"`。",
].join("\n");

export const DEFAULT_MONITOR_TEMPLATE = `### 耗时等待与外部监控防打断委托策略

为避免长耗时等待占用当前回合导致用户后续发消息触发取消（\`session/cancel\`），请严格按以下**正反双向分流规则**执行：

#### 1. 保留给原生工具的场景（严禁被本策略拦截）
- **快速多文件并发检索、代码阅读与轻量调研**：继续正常使用内置 \`invoke_subagent\` 或 \`run_workflow\`（编码实现或独立审查若命中专属委托策略，按对应策略执行）。
- **秒级或短时间可直接返回的常规命令**（单次测试、构建检查、文件处理、Git 状态查询等）：继续直接使用 \`run_command\`。
- **需要持续常驻的本地服务**（如 dev server、watcher、tunnel）：继续使用 \`IsDaemon: true\` 或 Paseo workspace script。

#### 2. 必须委托给独立 Paseo 子 Agent 的外部耗时执行与等待场景
凡预计耗时超过 2–3 分钟的外部执行或等待（含多路并行与试错重跑），按以下场景触发本规则：
{{var:delegated_scenes}}

#### 3. 触发委托时的强制三步契约
1. **启动独立 Paseo 监控子 Agent**：调用 Paseo \`create_agent\` 工具（不要使用内置 \`invoke_subagent\` 挂起当前会话），配置如下：
   {{profile:monitor}}
   在 \`initialPrompt\` 中向监控子 Agent 明确交代：监控目标标识（ID / PID / 日志路径 / URL）、**预估耗时（ETA）与首轮等待时长**、分档轮询间隔与超 ETA 退避、最大超时上限、等待方式（具备 \`clock.sleep\` 等原生可打断等待工具时优先使用，严禁切后台早退）、成功或失败终态判定标准，以及最终回报摘要格式。
2. **附加执行约束**：
{{var:extra_constraints}}
3. **主会话零挂起并立即结束回合**：全部监控子 Agent 派发完成后，确保本会话无未结束的等待或后台长任务，简要告知用户已派发清单后**直接结束当前回合（\`end_turn\`）**，等待子 Agent 完成后通过 Paseo 队列自动回报（留挂长任务会锁死 \`running\` 态并阻塞其他子 Agent 回调）。`;

export const DEFAULT_MONITOR_DELEGATION_POLICY: PolicyRule = {
  id: "delegate-long-monitors",
  name: "耗时监控委托（防打断）",
  description:
    "仅将外部阻塞轮询与长耗时守候委托给独立 Paseo 子 Agent 并立即结束当前回合，按 ETA 分档与超 ETA 退避、优先原生可打断等待工具，完全保留 agy 内置并发子 Agent（探索/审查/编码）。",
  enabled: true,
  priority: 100,
  delivery: { mode: "always", filePatterns: [], promptPatterns: [] },
  scope: {
    providers: ["better-paseo-antigravity", "better-paseo-antigravity-custom", "antigravity"],
    workspacePatterns: [],
    agentRole: "root-only",
    composerControl: true,
  },
  bindings: {
    profiles: {
      monitor: {
        id: "",
        name: "",
      },
    },
    vars: {
      delegated_scenes: DEFAULT_DELEGATED_SCENES,
      extra_constraints: DEFAULT_MONITOR_CONSTRAINTS,
    },
  },
  template: DEFAULT_MONITOR_TEMPLATE,
};

export const DEFAULT_CHORE_SCENES = [
  "- 大体量日志/报错分析、长链路构建或完整测试矩阵运行与失败根因定位",
  "- 外部文档、API 变更、GitHub Issue 或依赖升级差异的系统调研与事实汇总",
  "- 跨目录/跨仓库消费者盘点、配置差异核对与变更影响面清单整理",
  "- 一次性只读数据核验、统计查询或大范围信息提取（返回浓缩结论，避免污染主上下文）",
].join("\n");

export const DEFAULT_CHORE_CONSTRAINTS = [
  "- 默认严格**只读执行**：严禁修改仓库业务源码、配置文件或执行破坏性 Git 操作（除非用户在当前轮次明确授权修改指定文件）。",
  "- 在 `initialPrompt` 中明确给出：核查目标、相关路径或命令、只读边界声明，以及输出格式要求（区分事实与推断，附 `file:line` 或真实命令输出证据）。",
  "- 子 Agent 完成后只带回浓缩事实与证据，由主会话负责架构设计、权衡决策与核心实现。",
].join("\n");

export const DEFAULT_CHORE_TEMPLATE = `### 杂活与批量任务分流策略

为守卫主会话上下文并把高噪音、机械耗时的只读杂活分流给独立执行角色，请严格按以下**正反双向门槛**执行：

#### 1. 保留给主会话与原生工具的场景（严禁外包）
- **架构设计、接口契约与小改动**（预计 1–2 分钟内可直接完成）：由主会话直接处理。
- **轻量快速的代码阅读与并行检索**：继续使用内置 \`invoke_subagent\`（\`research\`）或常规短命令，不引入外部 Agent 冷启动开销。
- **外部阻塞轮询与长耗时守候**：遵循耗时监控策略（派完即 \`end_turn\`），不与本策略混用。

#### 2. 优先委派给独立子 Agent 的只读杂活场景
当任务会产生大量上下文噪音、耗时较长或需要反复盘点排查时，优先委派：
{{var:chore_scenes}}

#### 3. 委派启动配置与边界
调用 Paseo \`create_agent\` 启动只读杂活子 Agent：
{{profile:chore}}

执行约束：
{{var:chore_constraints}}`;

export const DEFAULT_ROUTINE_CHORES_POLICY: PolicyRule = {
  id: "delegate-routine-chores",
  name: "杂活与批量任务分流",
  description:
    "将高噪音、机械耗时的只读杂活（日志排查、测试矩阵定位、外部调研、跨仓盘点）分流给独立 Paseo 子 Agent，主会话专注设计与核心实现。",
  enabled: true,
  priority: 150,
  delivery: { mode: "always", filePatterns: [], promptPatterns: [] },
  scope: {
    providers: ["better-paseo-antigravity", "better-paseo-antigravity-custom", "antigravity"],
    workspacePatterns: [],
    agentRole: "root-only",
    composerControl: true,
  },
  bindings: {
    profiles: {
      chore: {
        id: "",
        name: "",
      },
    },
    vars: {
      chore_scenes: DEFAULT_CHORE_SCENES,
      chore_constraints: DEFAULT_CHORE_CONSTRAINTS,
    },
  },
  template: DEFAULT_CHORE_TEMPLATE,
};

export const DEFAULT_REVIEW_TRIGGERS = [
  "- 用户明确要求审查或挑刺（如“审一下”、“review”、“检查一下风险”）",
  "- 完成跨多文件、公共接口、配置存储或安全边界的重要改动，且未经过跨模型实现与主会话交叉验收时，在最终提交或交付前触发",
  "- 同一故障连续修复 2 次仍未解决，需要独立第二视角做只读根因诊断",
].join("\n");

export const DEFAULT_REVIEW_CONSTRAINTS = [
  "- 严格**只读审查**：在 `initialPrompt` 中明确禁止修改、创建或删除任何项目文件。",
  "- 简报必须提供：基线 SHA（`git rev-parse HEAD` 或基准分支）、变更文件与 diff 范围、项目规范文档路径（如 `CODING_STANDARDS.md` / `AGENTS.md` 及其威胁模型节）。",
  "- 要求按 `P0–P3` 分级输出发现，每条注明「正常操作即可触发」还是「需受信主体主动篡改」，并附可复现依据或 `file:line`。",
  "- 主会话收到结论后须先自行复验 P0–P2 再决定修复；复审最多 2 轮，P3 与未证实项交由用户裁定。",
].join("\n");

export const DEFAULT_REVIEW_TEMPLATE = `### 独立只读审查与诊断策略

为避免自写自审的认知盲区，同时不打扰日常轻量开发，请严格按以下**低打扰触发条件**执行：

#### 1. 不主动触发的场景（保护额度与响应速度）
- 几行小修、文案/注释调整、单纯问答或未收尾的中间草稿：**严禁**主动启动独立审查。

#### 2. 触发独立审查与诊断的条件
仅在满足以下条件之一时委派独立审查子 Agent：
{{var:review_triggers}}

#### 3. 审查启动配置与契约
调用 Paseo \`create_agent\` 启动只读审查子 Agent：
{{profile:reviewer}}

审查契约：
{{var:review_constraints}}`;

export const DEFAULT_INDEPENDENT_REVIEW_POLICY: PolicyRule = {
  id: "delegate-independent-review",
  name: "独立只读审查与诊断",
  description:
    "低打扰的跨模型只读 Code Review 与根因诊断策略：日常小改动不主动触发，仅在用户要求、重要改动交付前或连续修复受阻时委派独立审查角色。",
  enabled: true,
  priority: 200,
  delivery: { mode: "always", filePatterns: [], promptPatterns: [] },
  scope: {
    providers: ["better-paseo-antigravity", "better-paseo-antigravity-custom", "antigravity"],
    workspacePatterns: [],
    agentRole: "root-only",
    composerControl: true,
  },
  bindings: {
    profiles: {
      reviewer: {
        id: "",
        name: "",
      },
    },
    vars: {
      review_triggers: DEFAULT_REVIEW_TRIGGERS,
      review_constraints: DEFAULT_REVIEW_CONSTRAINTS,
    },
  },
  template: DEFAULT_REVIEW_TEMPLATE,
};

export const DEFAULT_PSTACK_FILE_PATTERNS = [
  "*/plugins/pstack/skills/poteto-mode/*",
  "*/plugins/pstack/skills/arena/*",
  "*/plugins/pstack/skills/interrogate/*",
  "*/plugins/pstack/skills/thermos/*",
];
export const DEFAULT_PSTACK_PROMPT_PATTERNS = [
  "/poteto-mode", "poteto-mode", "/arena", "/interrogate", "/thermos",
];

export const DEFAULT_PSTACK_ROUTING_POLICY: PolicyRule = {
  id: "pstack-paseo-routing",
  name: "pstack / poteto-mode 按需跨模型路由",
  description: "读取 pstack 技能文件或命中指令时，按任务分配原生子会话与 Paseo Profile。",
  enabled: false,
  priority: 250,
  delivery: {
    mode: "on-demand",
    filePatterns: [...DEFAULT_PSTACK_FILE_PATTERNS],
    promptPatterns: [...DEFAULT_PSTACK_PROMPT_PATTERNS],
  },
  scope: {
    providers: ["better-paseo-antigravity", "better-paseo-antigravity-custom", "antigravity"],
    workspacePatterns: [],
    agentRole: "root-only",
    composerControl: true,
  },
  bindings: {
    profiles: {
      backend: { id: "", name: "" },
      backend_high: { id: "", name: "" },
      reviewer: { id: "", name: "" },
      worker: { id: "", name: "" },
    },
    vars: { extra_notes: "明确委派范围和验收命令；审查只读，子会话不得递归委派。" },
  },
  template: `### pstack / poteto-mode 跨模型协作
若无 paseo MCP（create_agent、create_workspace），按 agy-tools.md 执行。工具可用时：
1. 当前主会话模型（如 Gemini 4 Neon / Carbon）负责设计、UI、文档、小改动、diff 审查和最终验证。多文件后端实现先用 create_workspace（isolation: "worktree"）隔离，在该工作区调用 create_agent：
{{profile:backend}}
涉及并发、状态机、存储或协议时改用：
{{profile:backend_high}}
2. interrogate、arena（含 Phase C 交叉评判）及高风险变更的 thermos 使用原生 Gemini invoke_subagent 与不同模型的 Paseo 角色配对。审查与交叉评判用：
{{profile:reviewer}}
独立执行用：
{{profile:worker}}
所有 Paseo 委派设置 notifyOnFinish: true，被动等待回报，禁止轮询。
3. 单模型家族轻量技能 how、why、no-comments、recall、reflect、setup-pstack 和轻量 swarm 仅用原生 invoke_subagent。
4. 规格超过 30 行时写入子会话可读的文件，initialPrompt 仅给出文件路径和简短任务说明。工作区有未提交改动时，先经用户确认提交基线再分叉；同一文件只允许一个写入者。
5. Gemini 主会话已交叉验收非 Gemini 后端实现时，跳过重复的同模型审查。验收并合入后归档已完成的临时子会话和工作树。
6. {{var:extra_notes}}`,
};

export interface PolicyPresetDefinition {
  presetId: "monitor-delegation" | "routine-chores" | "independent-review" | "custom-guardrail" | "pstack-routing";
  defaultRule: PolicyRule;
}

export const POLICY_PRESETS: readonly PolicyPresetDefinition[] = [
  {
    presetId: "monitor-delegation",
    defaultRule: DEFAULT_MONITOR_DELEGATION_POLICY,
  },
  {
    presetId: "routine-chores",
    defaultRule: DEFAULT_ROUTINE_CHORES_POLICY,
  },
  {
    presetId: "independent-review",
    defaultRule: DEFAULT_INDEPENDENT_REVIEW_POLICY,
  },
  {
    presetId: "custom-guardrail",
    defaultRule: {
      id: "custom-behavior-policy",
      name: "通用行为与工作区策略",
      description: "注入自定义编码约定、资源租约规则、Git 护栏或输出偏好。",
      enabled: false,
      priority: 300,
      delivery: { mode: "always", filePatterns: [], promptPatterns: [] },
      scope: {
        providers: ["*"],
        workspacePatterns: [],
        agentRole: "all",
        composerControl: true,
      },
      bindings: {
        profiles: {},
        vars: {
          rules: "- 遵循当前仓库 AGENTS.md 与既有模块边界（工作目录：{{agent.cwd}}）\n- 未经明确要求不执行破坏性操作或强制推送",
        },
      },
      template: `### 会话行为策略约束

请在当前会话中遵守以下策略要求：
{{var:rules}}`,
    },
  },
  {
    presetId: "pstack-routing",
    defaultRule: DEFAULT_PSTACK_ROUTING_POLICY,
  },
];

export const agentPoliciesSettingsSchema = z.object({
  /** Global master switch for automatic `agent.open.before` injection (attachments remain available). */
  enabled: z.boolean().catch(true),
  /** UI language: auto follows Paseo's app locale, or override to English / Simplified Chinese. */
  language: policyLanguageSchema.catch("auto"),
  /** Ordered list of behavioral policy rules. */
  policies: z.array(policyRuleSchema).max(64).default([DEFAULT_MONITOR_DELEGATION_POLICY]),
});

export type AgentPoliciesSettings = z.output<typeof agentPoliciesSettingsSchema>;

export const DEFAULT_AGENT_POLICIES_SETTINGS: AgentPoliciesSettings =
  agentPoliciesSettingsSchema.parse({});

export const localPolicyRuleOverrideSchema = z.object({
  /** Override whether this policy is enabled on this host (`undefined` = follow shared baseline). */
  enabled: z.boolean().optional(),
  /** Host-local `{{profile:<slot>}}` overrides (only keys present override shared slots). */
  profiles: z.record(z.string().min(1).max(64), policyProfileRefSchema).default({}),
  /** Host-local `{{var:<key>}}` overrides (only keys present override shared variables). */
  vars: z.record(z.string().min(1).max(64), z.string().max(32000)).default({}),
  /** Optional host-local workspace filter override (`undefined` = follow shared baseline). */
  workspacePatterns: z.array(z.string().trim().min(1).max(400)).max(32).optional(),
});
export type LocalPolicyRuleOverride = z.output<typeof localPolicyRuleOverrideSchema>;

export const localHostOverridesSchema = z.object({
  version: z.literal(1).default(1),
  agyHookAutoInstall: z.boolean().optional(),
  /** Optional master switch override on this host (`undefined` = follow shared `settings.enabled`). */
  enabled: z.boolean().optional(),
  /** Per-policy local overrides keyed by `policy.id`. */
  policies: z.record(z.string().min(1).max(80), localPolicyRuleOverrideSchema).default({}),
});
export type LocalHostOverrides = z.output<typeof localHostOverridesSchema>;

export const EMPTY_LOCAL_HOST_OVERRIDES: LocalHostOverrides = localHostOverridesSchema.parse({});

export const agentPoliciesSettings = defineSettings({
  id: "agent-policies",
  scope: "host",
  version: 1,
  schema: agentPoliciesSettingsSchema,
});

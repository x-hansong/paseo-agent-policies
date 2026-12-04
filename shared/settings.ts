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
  "- Dataphin / ODPS / 大数据 SQL 提交后的异步执行轮询与结果等待",
  "- 远端 GPU / Colab / 模型训练 / 视频渲染或长耗时批处理脚本的进度守候与日志盯梢",
  "- CI / GitHub Actions / 镜像构建与部署流水线的完成等待",
  "- 任何预计阻塞等待超过 2 分钟、期间以周期性状态查询或日志轮询为主的耗时监控操作",
].join("\n");

export const DEFAULT_MONITOR_CONSTRAINTS = [
  "- 监控子 Agent 仅负责只读状态查询、日志轮询与终态结果汇总，严禁修改主工作区业务源码或执行破坏性 Git 操作。",
  "- 如需先提交异步任务获取 query_id / job_id / pid / log_path，主 Agent 可快速提交拿到标识后立即委派监控（不本地等待），或将提交与轮询一并交给监控子 Agent。",
  "- 监控子 Agent 必须设置明确的轮询间隔与最大超时上限；正常结束即可通过 notifyOnFinish 队列回报，若主动调用 send_agent_prompt 严禁传入 activeTurnBehavior: \"interrupt\"。",
].join("\n");

export const DEFAULT_MONITOR_TEMPLATE = `### 耗时等待与外部监控防打断委托策略

为避免长耗时等待占用当前回合导致用户后续发消息触发取消（\`session/cancel\`），请严格按以下**正反双向分流规则**执行：

#### 1. 保留给原生工具的场景（严禁被本策略拦截）
- **多文件并发检索、代码阅读、调研、多视角审查、并行编码**：继续正常使用内置 \`invoke_subagent\` 或 \`run_workflow\`。
- **秒级或短时间可直接返回的常规命令**（单次测试、构建检查、文件处理、Git 状态查询等）：继续直接使用 \`run_command\`。
- **需要持续常驻的本地服务**（如 dev server、watcher、tunnel）：继续使用 \`IsDaemon: true\` 或 Paseo workspace script。

#### 2. 必须委托给独立 Paseo 子 Agent 的外部耗时等待场景
仅当操作属于以下**阻塞轮询 / 耗时监控场景**时触发本规则：
{{var:delegated_scenes}}

#### 3. 触发委托时的强制三步契约
1. **启动独立 Paseo 监控子 Agent**：调用 Paseo \`create_agent\` 工具（不要使用内置 \`invoke_subagent\` 挂起当前会话），配置如下：
   {{profile:monitor}}
   在 \`initialPrompt\` 中向监控子 Agent 明确交代：监控目标标识（ID / PID / 日志路径 / URL）、轮询间隔与超时时间、成功或失败终态判定标准，以及最终回报摘要格式。
2. **附加执行约束**：
{{var:extra_constraints}}
3. **主会话零挂起并立即结束回合**：委派创建成功后，**严禁**在当前主会话中留挂 \`sleep\` / \`wait\` 或后台轮询命令；请立即向用户简要说明已委派的监控子 Agent 信息并**直接结束当前回合（\`end_turn\`）**，等待子 Agent 完成后通过 Paseo 队列自动回报。`;

export const DEFAULT_MONITOR_DELEGATION_POLICY: PolicyRule = {
  id: "delegate-long-monitors",
  name: "耗时监控委托（防打断）",
  description:
    "仅将外部阻塞轮询与长耗时守候委托给独立 Paseo 子 Agent 并立即结束当前回合，完全保留 agy 内置并发子 Agent（探索/审查/编码）。",
  enabled: true,
  priority: 100,
  scope: {
    providers: ["better-paseo-antigravity", "antigravity"],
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

export interface PolicyPresetDefinition {
  presetId: "monitor-delegation" | "profile-specialist" | "custom-guardrail";
  defaultRule: PolicyRule;
}

export const POLICY_PRESETS: readonly PolicyPresetDefinition[] = [
  {
    presetId: "monitor-delegation",
    defaultRule: DEFAULT_MONITOR_DELEGATION_POLICY,
  },
  {
    presetId: "profile-specialist",
    defaultRule: {
      id: "profile-specialist-handoff",
      name: "独立专家角色委派（绑定 Profile）",
      description: "将特定专项任务（如独立只读代码审查、根因诊断）按绑定 Profile 委派给独立 Paseo 子 Agent。",
      enabled: false,
      priority: 200,
      scope: {
        providers: ["*"],
        workspacePatterns: [],
        agentRole: "root-only",
        composerControl: true,
      },
      bindings: {
        profiles: {
          specialist: {
            id: "",
            name: "",
          },
        },
        vars: {
          trigger_when: "- 完成重要代码实现后需要独立只读 Code Review（Standards / Spec 双轴核对）\n- 同一故障连续两次修复未果，需要独立第二视角做根因诊断",
        },
      },
      template: `### 独立专家角色委派策略

当满足以下触发条件时，请通过 Paseo \`create_agent\` 启动独立的专家子 Agent 协助处理，避免自写自审：
{{var:trigger_when}}

#### 委派启动配置
{{profile:specialist}}

委派时在 \`initialPrompt\` 中提供完整基线 SHA、变更范围、验收标准与只读边界说明，发出后等待其完成通知再做汇总决策。`,
    },
  },
  {
    presetId: "custom-guardrail",
    defaultRule: {
      id: "custom-behavior-policy",
      name: "通用行为与工作区策略",
      description: "注入自定义编码约定、资源租约规则、Git 护栏或输出偏好。",
      enabled: false,
      priority: 300,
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

import { defineTranslations, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useCallback, useMemo } from "react";
import {
  DEFAULT_AGENT_POLICIES_SETTINGS,
  type PolicyLanguage,
  agentPoliciesSettings,
} from "../shared/settings";

export const EN_MESSAGES = {
  pluginTitle: "Agent Policies",
  attachmentTitle: "Agent policy",
  attachmentPickerTitle: "Attach agent policy to this turn",
  attachmentSearchPlaceholder: "Search policy name, ID, provider, or content…",
  slashDescription: "Open Agent Policies studio, or attach a policy by ID (/policies <id>)",
  commandOpenGlobal: "Manage Agent Policies",
  commandOpenAgent: "Agent Policies & Prompt Preview",
  composerControlTitle: "Policies",
  composerControlWithCount: "Policies ({{count}})",
  composerControlRunningWithAttachments: "Policies ({{active}}+{{attached}})",

  // Loading & error
  settingsLoadError: "Failed to load Agent Policies settings: {{error}}",
  saveFailed: "Failed to save policies. Please try again.",
  savedToast: "Saved shared policy settings",
  savedLocalToast: "Saved local override for {{host}}",
  clearedLocalToast: "Cleared local overrides on {{host}}",
  resetToast: "Reset shared policies to defaults",
  copiedToast: "Copied rendered prompt to clipboard",
  copyFailedToast: "Failed to copy text",
  attachedPolicyToast: "Attached policy \"{{name}}\" to composer",
  removedAttachmentToast: "Removed policy \"{{name}}\" from composer",

  // Composer combobox items
  composerDraftAutoOn: "Auto ON · {{scope}}",
  composerDraftAutoOff: "Auto OFF · {{scope}}",
  composerDraftForcedOn: "Forced ON for this new session (tap to mute)",
  composerDraftForcedOff: "Muted for this new session (tap to restore auto)",
  composerDraftResetLabel: "Reset session policy overrides",
  composerDraftResetDesc: "Clear manual overrides ({{count}}) and follow host rules",
  composerAgentAutoActiveHint: "Active for session · tap to also attach to this turn · {{scope}}",
  composerAgentAttachHint: "Not auto-injected · tap to attach to this turn · {{scope}}",
  composerAgentAttachedHint: "Attached to this turn (tap to remove)",
  composerOpenStudioLabel: "Open Agent Policies Studio…",
  composerOpenStudioDesc: "Edit shared policies, set host-local Profiles, or preview prompt",

  // Studio sections
  sectionGeneral: "Global Switch, Host Overrides & Language",
  masterEnabledLabel: "Shared Master Switch (Synced)",
  masterEnabledHint:
    "Default automatic injection state across synced hosts via agent.open.before.",
  hostMasterOverrideLabel: "This Host Override ({{host}} · Unsynced)",
  hostMasterOverrideHint:
    "Stored in {{path}} outside Fleet Sync — overrides this machine only without sync conflicts.",
  inheritSharedOn: "Follow Shared (Currently ON)",
  inheritSharedOff: "Follow Shared (Currently OFF)",
  localForceOn: "Force ON on {{host}} only",
  localForceOff: "Force OFF on {{host}} only",
  clearAllLocalBtn: "Clear All Local Overrides ({{host}})",
  languageLabel: "Interface Language",
  languageHint: "Follow Paseo app language or override explicitly.",
  languageAuto: "Auto (Follow App)",
  languageEn: "English",
  languageZh: "简体中文",

  sectionPolicies: "Behavioral Policies ({{count}})",
  sectionPoliciesHint:
    "Shared rules sync across hosts; use \"This Host ({{host}})\" controls on any rule to bind machine-specific Profiles, switches, or variables locally without sync conflicts.",
  addPresetMonitor: "+ Monitor Delegation",
  addPresetChores: "+ Routine Chores",
  addPresetReview: "+ Independent Review",
  addPresetCustom: "+ Custom Policy",
  resetDefaultsBtn: "Reset Shared Defaults",

  // Policy card
  badgeRootOnly: "Root only",
  badgeSubagentsOnly: "Subagents only",
  badgeAllRoles: "All sessions",
  badgeAllProviders: "All providers (*)",
  badgePriority: "Priority {{priority}}",
  badgeComposer: "Composer",
  badgeLocalOverride: "Local Override · {{host}}",
  badgeEffectiveOn: "Effective: ON",
  badgeEffectiveOff: "Effective: OFF",
  ruleSharedEnabledLabel: "{{name}} (Shared Default)",
  ruleLocalEnabledLabel: "This Host Switch ({{host}})",
  sharedProfileSlotLabel: "Shared Profile ({{slot}})",
  localProfileSlotLabel: "This Host Profile ({{slot}} @ {{host}})",
  followSharedProfileOption: "Follow Shared ({{summary}})",
  sharedUnboundShort: "Unbound",
  profileUnboundOption: "Unbound (discover via list_profiles)",
  profileMissingTag: "{{name}} (not on this host)",
  btnClearRuleLocal: "Clear Local",
  btnEdit: "Edit",
  btnDuplicate: "Duplicate",
  btnDelete: "Delete",
  emptyPoliciesHint: "No policies configured yet. Add a preset above to get started.",

  // Editor modal
  modalCreateTitle: "New Policy Rule",
  modalEditTitle: "Edit Policy: {{name}}",
  fieldName: "Policy Name (Shared)",
  fieldId: "Policy ID (letters, digits, - or _)",
  fieldDescription: "Short Description",
  fieldPriority: "Priority (lower = earlier)",
  fieldEnabled: "Enable by default (Shared)",
  fieldEnabledHint: "Synced baseline state across hosts.",
  fieldComposerControl: "Show in Composer quick-picker",
  fieldComposerControlHint: "Allow per-session override in draft composer and quick attach in active sessions.",
  fieldAgentRole: "Target Agent Hierarchy",
  roleRootOnly: "Root sessions only (Recommended — prevents child recursion)",
  roleSubagentsOnly: "Child subagents only",
  roleAll: "All sessions (Root + Subagents)",
  fieldProviders: "Target Providers (Shared)",
  fieldProvidersHint: "Tap chips to toggle, or enter comma-separated provider IDs (`*` = all).",
  fieldWorkspacePatterns: "Shared Workspace Path Filters (optional, one per line)",
  fieldWorkspacePatternsHint:
    "Leave blank for all workspaces. Supports substring (`afu-memory`), globs (`*/video-*`), path prefixes, and `!exclude`.",
  sectionProfileSlots: "Shared Profile Bindings (Synced)",
  sectionProfileSlotsHint:
    "Default Profile per slot across hosts. Machine-specific Profile overrides can be set right on the policy card or below.",
  addSlotPlaceholder: "New slot name (e.g. monitor)",
  addBtn: "Add",
  removeBtn: "Remove",
  sectionVars: "Shared Configurable Variables (Synced)",
  sectionVarsHint: "Reference any key as double-braced var:key in the template.",
  addVarPlaceholder: "New variable key (e.g. delegated_scenes)",
  sectionLocalModal: "This Host Overrides ({{host}} · Unsynced Local File)",
  sectionLocalModalHint:
    "Values set here are saved only to {{path}} on {{host}} and override the shared rule above without touching Fleet Sync.",
  localVarOverrideLabel: "Local override for var:{{key}} (leave blank to follow shared)",
  localWorkspaceOverrideToggle: "Override workspace path filters on {{host}}",
  localWorkspaceOverrideHint: "When enabled, replaces shared workspace filters on this machine only.",
  sectionTemplate: "Shared Prompt Template",
  sectionTemplateHint:
    "Placeholders: profile:<slot>, var:<key>, agent.provider, agent.cwd, agent.workspaceId, agent.id (wrapped in double curly braces).",
  btnCancel: "Cancel",
  btnSavePolicy: "Save Policy",
  validationIdError: "Policy ID must be unique and use only letters, digits, '-' or '_'.",
  validationRequiredError: "Policy Name, ID, and Template are required.",

  // Live preview section
  sectionPreview: "Live Injection Preview",
  previewProviderLabel: "Test Provider",
  previewCwdLabel: "Test Workspace Cwd",
  previewSubagentLabel: "Simulate Child Subagent (paseo.parent-agent-id present)",
  previewIgnoreLocalLabel: "Ignore Local Overrides (Preview Shared Baseline Only)",
  previewRunBtn: "Refresh Preview",
  previewCopyBtn: "Copy Prompt",
  previewNoMatch: "No policies matched this context — nothing will be appended to System Prompt.",
  previewMatchedSummary: "{{count}} policy block(s) will be appended to System Prompt:",
  reason_matched: "Matched",
  "reason_forced-on": "Forced ON",
  "reason_master-disabled": "Master switch OFF",
  "reason_policy-disabled": "Disabled",
  "reason_forced-off": "Muted",
  "reason_role-mismatch": "Role skipped",
  "reason_provider-mismatch": "Provider skipped",
  "reason_workspace-mismatch": "Workspace skipped",
} as const;

export type MessageKey = keyof typeof EN_MESSAGES;

export const ZH_CN_MESSAGES: Record<MessageKey, string> = {
  pluginTitle: "Agent 策略注入",
  attachmentTitle: "Agent 策略规则",
  attachmentPickerTitle: "向当前轮次挂载 Agent 策略规则",
  attachmentSearchPlaceholder: "搜索策略名称、ID、Provider 或规则内容…",
  slashDescription: "打开 Agent 策略工作台，或按 ID 挂载单轮策略 (/policies <id>)",
  commandOpenGlobal: "管理 Agent 行为策略",
  commandOpenAgent: "Agent 策略配置与注入预览",
  composerControlTitle: "策略",
  composerControlWithCount: "策略 ({{count}})",
  composerControlRunningWithAttachments: "策略 ({{active}}+{{attached}})",

  // Loading & error
  settingsLoadError: "加载策略配置失败：{{error}}",
  saveFailed: "保存策略失败，请重试。",
  savedToast: "已保存共享策略配置（可跨机同步）",
  savedLocalToast: "已保存本机专属覆盖（仅 {{host}} 生效）",
  clearedLocalToast: "已清除 {{host}} 上的本机覆盖配置",
  resetToast: "已恢复共享默认策略配置",
  copiedToast: "已复制渲染后的提示词",
  copyFailedToast: "复制失败",
  attachedPolicyToast: "已向当前输入框挂载策略「{{name}}」",
  removedAttachmentToast: "已从当前输入框移除策略「{{name}}」",

  // Composer combobox items
  composerDraftAutoOn: "自动生效 · {{scope}}",
  composerDraftAutoOff: "默认未命中 · {{scope}}",
  composerDraftForcedOn: "当前新会话已强制开启（点击改为静音）",
  composerDraftForcedOff: "当前新会话已静音跳过（点击恢复自动）",
  composerDraftResetLabel: "重置当前会话策略覆盖",
  composerDraftResetDesc: "清除手动覆盖（{{count}} 项），恢复按本机合并策略自动匹配",
  composerAgentAutoActiveHint: "会话已匹配自动注入 · 点击可额外挂入本轮 · {{scope}}",
  composerAgentAttachHint: "未自动注入 · 点击将策略挂入本轮消息 · {{scope}}",
  composerAgentAttachedHint: "已挂载到本轮消息（点击移除）",
  composerOpenStudioLabel: "打开 Agent 策略工作台…",
  composerOpenStudioDesc: "编辑共享策略、设置本机专属 Profile 覆盖或预览提示词",

  // Studio sections
  sectionGeneral: "全局总开关、本机覆盖与语言",
  masterEnabledLabel: "共享默认总开关（随 Fleet Sync 同步）",
  masterEnabledHint:
    "跨主机共享的默认自动注入开关（agent.open.before）。",
  hostMasterOverrideLabel: "本机总开关覆盖（仅 {{host}} · 不同步）",
  hostMasterOverrideHint:
    "保存在本机 {{path}}（位于 Fleet Sync 目录之外），仅对当前机器生效，不会引发多机同步冲突。",
  inheritSharedOn: "跟随共享配置（当前：开启）",
  inheritSharedOff: "跟随共享配置（当前：关闭）",
  localForceOn: "仅在 {{host}} 本机强制开启",
  localForceOff: "仅在 {{host}} 本机强制关闭",
  clearAllLocalBtn: "清空本机全部覆盖项（{{host}}）",
  languageLabel: "界面语言",
  languageHint: "自动跟随 Paseo 客户端语言，或手动固定语言。",
  languageAuto: "自动跟随客户端",
  languageEn: "English",
  languageZh: "简体中文",

  sectionPolicies: "行为策略列表（{{count}}）",
  sectionPoliciesHint:
    "共享策略会在多机间自动同步；每张卡片上均可单独设置「本机专属 Profile / 开关覆盖（仅 {{host}} 生效）」，互不污染、零冲突。",
  addPresetMonitor: "+ 耗时监控委托",
  addPresetChores: "+ 杂活与批量分流",
  addPresetReview: "+ 独立审查与诊断",
  addPresetCustom: "+ 通用行为策略",
  resetDefaultsBtn: "恢复共享默认",

  // Policy card
  badgeRootOnly: "仅顶层主 Agent",
  badgeSubagentsOnly: "仅子 Agent",
  badgeAllRoles: "全部会话",
  badgeAllProviders: "全部 Provider (*)",
  badgePriority: "优先级 {{priority}}",
  badgeComposer: "输入框可控",
  badgeLocalOverride: "本机已覆盖 · {{host}}",
  badgeEffectiveOn: "本机实际：开启",
  badgeEffectiveOff: "本机实际：关闭",
  ruleSharedEnabledLabel: "{{name}}（共享默认开关）",
  ruleLocalEnabledLabel: "本机专属开关（仅 {{host}}）",
  sharedProfileSlotLabel: "共享默认 Profile ({{slot}})",
  localProfileSlotLabel: "本机覆盖 Profile ({{slot}} @ {{host}})",
  followSharedProfileOption: "跟随共享默认（{{summary}}）",
  sharedUnboundShort: "未绑定",
  profileUnboundOption: "不固定绑定（由模型调 list_profiles 自选）",
  profileMissingTag: "{{name}}（当前主机不存在，按名称待匹配）",
  btnClearRuleLocal: "清除本机覆盖",
  btnEdit: "编辑",
  btnDuplicate: "复制",
  btnDelete: "删除",
  emptyPoliciesHint: "当前暂无策略，点击上方按钮从预设快速添加。",

  // Editor modal
  modalCreateTitle: "新建行为策略",
  modalEditTitle: "编辑策略：{{name}}",
  fieldName: "策略名称（共享）",
  fieldId: "策略 ID（仅限字母、数字、- 或 _）",
  fieldDescription: "简要说明",
  fieldPriority: "注入优先级（数字越小越靠前）",
  fieldEnabled: "共享默认启用",
  fieldEnabledHint: "多台主机同步的默认开关状态。",
  fieldComposerControl: "在输入框工具栏显示快捷控制",
  fieldComposerControlHint: "新建会话时可单会话覆盖开关；已打开的老会话可一键挂载为本轮策略附件。",
  fieldAgentRole: "生效会话层级（防套娃关键项）",
  roleRootOnly: "仅顶层主 Agent（推荐 — 防止被派出的子 Agent 递归套娃）",
  roleSubagentsOnly: "仅 Paseo 子 Agent",
  roleAll: "全部会话（主 Agent + 子 Agent）",
  fieldProviders: "适用 Provider（共享）",
  fieldProvidersHint: "点击标签快速切换，或输入逗号分隔的 Provider ID（`*` 表示全部）。",
  fieldWorkspacePatterns: "共享工作区目录过滤（可选，每行一条）",
  fieldWorkspacePatternsHint:
    "留空表示所有工作区生效。支持目录子串（如 `afu-memory`）、通配符（`*/video-*`）、绝对路径前缀及 `!排除规则`。",
  sectionProfileSlots: "共享默认 Profile 绑定（随同步生效）",
  sectionProfileSlotsHint:
    "跨机共享的默认 Profile；若各机器使用的模型/Profile 不同，可直接在策略卡片上选「本机覆盖 Profile」。",
  addSlotPlaceholder: "新槽位名（例如 monitor）",
  addBtn: "添加",
  removeBtn: "移除",
  sectionVars: "共享可配置变量（随同步生效）",
  sectionVarsHint: "把通用的场景清单、约束列表抽成双花括号 var:变量名。",
  addVarPlaceholder: "新变量名（例如 delegated_scenes）",
  sectionLocalModal: "本机专属覆盖项（仅 {{host}} · 本地文件不同步）",
  sectionLocalModalHint:
    "以下内容仅写入 {{host}} 本机 {{path}}，优先于上方共享配置生效，不会改动 Fleet Sync 同步文件。",
  localVarOverrideLabel: "本机覆盖变量 var:{{key}}（留空则跟随上方共享值）",
  localWorkspaceOverrideToggle: "在 {{host}} 上覆盖工作区目录过滤规则",
  localWorkspaceOverrideHint: "开启后仅在当前机器使用下方目录规则替代共享目录过滤。",
  sectionTemplate: "共享策略提示词模板（Markdown）",
  sectionTemplateHint:
    "可用双花括号占位符：profile:<槽位>、var:<变量>、agent.provider、agent.cwd、agent.workspaceId、agent.id。",
  btnCancel: "取消",
  btnSavePolicy: "保存配置",
  validationIdError: "策略 ID 必须唯一，且仅包含字母、数字、'-' 或 '_'。",
  validationRequiredError: "策略名称、ID 和提示词模板均不能为空。",

  // Live preview section
  sectionPreview: "实时注入效果预览",
  previewProviderLabel: "测试 Provider",
  previewCwdLabel: "测试工作目录 (cwd)",
  previewSubagentLabel: "模拟子 Agent 身份（含 paseo.parent-agent-id）",
  previewIgnoreLocalLabel: "忽略本机覆盖（仅预览跨机共享基线）",
  previewRunBtn: "刷新预览",
  previewCopyBtn: "复制渲染结果",
  previewNoMatch: "当前模拟条件下无匹配策略 — 不会向 System Prompt 追加任何内容。",
  previewMatchedSummary: "当前模拟条件下将向 System Prompt 注入 {{count}} 条策略块：",
  reason_matched: "自动命中",
  "reason_forced-on": "单会话强制开启",
  "reason_master-disabled": "全局开关已关",
  "reason_policy-disabled": "未启用",
  "reason_forced-off": "单会话已静音",
  "reason_role-mismatch": "层级不匹配",
  "reason_provider-mismatch": "Provider 不匹配",
  "reason_workspace-mismatch": "工作区不匹配",
};

export const agentPoliciesMessages = defineTranslations({
  resources: {
    en: EN_MESSAGES,
    "zh-CN": ZH_CN_MESSAGES,
  },
});

function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
    params[key] !== undefined ? String(params[key]) : `{{${key}}}`,
  );
}

export function usePoliciesI18n() {
  const hostI18n = useTranslation(agentPoliciesMessages);
  const settingsState = useSettings(agentPoliciesSettings);

  const languagePref: PolicyLanguage =
    settingsState.status === "ready"
      ? settingsState.values.language
      : DEFAULT_AGENT_POLICIES_SETTINGS.language;

  const isZh = useMemo(() => {
    if (languagePref === "zh-CN") return true;
    if (languagePref === "en") return false;
    return hostI18n.locale.toLowerCase().startsWith("zh");
  }, [languagePref, hostI18n.locale]);

  const t = useCallback(
    (key: MessageKey, params?: Record<string, string | number>): string => {
      if (languagePref === "auto") {
        return (hostI18n.t as (k: MessageKey, p?: Record<string, string | number>) => string)(
          key,
          params,
        );
      }
      const dict = isZh ? ZH_CN_MESSAGES : EN_MESSAGES;
      return interpolate(dict[key] ?? EN_MESSAGES[key], params);
    },
    [languagePref, isZh, hostI18n],
  );

  return { t, isZh, languagePref };
}

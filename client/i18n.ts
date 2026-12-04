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

  // Loading & error
  settingsLoadError: "Failed to load Agent Policies settings: {{error}}",
  saveFailed: "Failed to save policies. Please try again.",
  savedToast: "Saved Agent Policies",
  resetToast: "Reset Agent Policies to defaults",
  copiedToast: "Copied rendered prompt to clipboard",
  copyFailedToast: "Failed to copy text",
  attachedPolicyToast: "Attached policy \"{{name}}\" to composer",
  removedAttachmentToast: "Removed policy \"{{name}}\" from composer",
  policyNotFoundToast: "Policy not found: {{id}}",

  // Composer combobox items
  composerDraftAutoOn: "Auto ON · {{scope}}",
  composerDraftAutoOff: "Auto OFF · {{scope}}",
  composerDraftForcedOn: "Forced ON for this new session (tap to mute)",
  composerDraftForcedOff: "Muted for this new session (tap to restore auto)",
  composerDraftResetLabel: "Reset session policy overrides",
  composerDraftResetDesc: "Clear manual overrides ({{count}}) and follow automatic scope rules",
  composerAgentAttachHint: "Tap to attach rendered policy to this turn · {{scope}}",
  composerAgentAttachedHint: "Attached to this turn (tap to remove)",
  composerOpenStudioLabel: "Open Agent Policies Studio…",
  composerOpenStudioDesc: "Edit policies, bind Paseo Profiles, or preview system prompt",

  // Studio sections
  sectionGeneral: "Global Switch & Language",
  masterEnabledLabel: "Automatic System Prompt Injection",
  masterEnabledHint:
    "Inject matching policies via agent.open.before when sessions start or reopen. Manual turn attachments remain available even when off.",
  languageLabel: "Interface Language",
  languageHint: "Follow Paseo app language or override explicitly.",
  languageAuto: "Auto (Follow App)",
  languageEn: "English",
  languageZh: "简体中文",

  sectionPolicies: "Behavioral Policies ({{count}})",
  sectionPoliciesHint:
    "Each rule matches by provider, workspace path, and root/subagent role. Profile slots expand server-side so agents call create_agent directly without extra list_profiles lookups.",
  addPresetMonitor: "+ Monitor Delegation",
  addPresetSpecialist: "+ Specialist Profile",
  addPresetCustom: "+ Custom Policy",
  resetDefaultsBtn: "Reset Defaults",

  // Policy card
  badgeRootOnly: "Root only",
  badgeSubagentsOnly: "Subagents only",
  badgeAllRoles: "All sessions",
  badgeAllProviders: "All providers (*)",
  badgePriority: "Priority {{priority}}",
  badgeComposer: "Composer",
  quickProfileSlotLabel: "Profile ({{slot}})",
  profileUnboundOption: "Unbound (discover via list_profiles)",
  profileMissingTag: "{{name}} (not on this host)",
  btnEdit: "Edit",
  btnDuplicate: "Duplicate",
  btnDelete: "Delete",
  emptyPoliciesHint: "No policies configured yet. Add a preset above to get started.",

  // Editor modal
  modalCreateTitle: "New Policy Rule",
  modalEditTitle: "Edit Policy: {{name}}",
  fieldName: "Policy Name",
  fieldId: "Policy ID (letters, digits, - or _)",
  fieldDescription: "Short Description",
  fieldPriority: "Priority (lower = earlier)",
  fieldEnabled: "Enable by default",
  fieldEnabledHint: "Automatically inject when scope matches.",
  fieldComposerControl: "Show in Composer quick-picker",
  fieldComposerControlHint: "Allow per-session override in draft composer and quick attach in active sessions.",
  fieldAgentRole: "Target Agent Hierarchy",
  roleRootOnly: "Root sessions only (Recommended — prevents child recursion)",
  roleSubagentsOnly: "Child subagents only",
  roleAll: "All sessions (Root + Subagents)",
  fieldProviders: "Target Providers",
  fieldProvidersHint: "Tap chips to toggle, or enter comma-separated provider IDs (`*` = all).",
  fieldWorkspacePatterns: "Workspace Path Filters (optional, one per line)",
  fieldWorkspacePatternsHint:
    "Leave blank for all workspaces. Supports substring (`afu-memory`), globs (`*/video-*`), path prefixes, and `!exclude`.",
  sectionProfileSlots: "Profile Bindings",
  sectionProfileSlotsHint:
    "Reference any slot as double-braced profile:slot in the template. Resolved server-side into create_agent parameters (matched by ID first, then Profile name across Fleet Sync hosts).",
  addSlotPlaceholder: "New slot name (e.g. monitor)",
  addBtn: "Add",
  removeBtn: "Remove",
  sectionVars: "Configurable Variables",
  sectionVarsHint: "Reference any key as double-braced var:key in the template to separate editable lists from prompt structure.",
  addVarPlaceholder: "New variable key (e.g. delegated_scenes)",
  sectionTemplate: "Prompt Template",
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

  // Loading & error
  settingsLoadError: "加载策略配置失败：{{error}}",
  saveFailed: "保存策略失败，请重试。",
  savedToast: "已保存 Agent 策略配置",
  resetToast: "已恢复默认策略配置",
  copiedToast: "已复制渲染后的提示词",
  copyFailedToast: "复制失败",
  attachedPolicyToast: "已向当前输入框挂载策略「{{name}}」",
  removedAttachmentToast: "已从当前输入框移除策略「{{name}}」",
  policyNotFoundToast: "未找到策略：{{id}}",

  // Composer combobox items
  composerDraftAutoOn: "自动生效 · {{scope}}",
  composerDraftAutoOff: "默认未命中 · {{scope}}",
  composerDraftForcedOn: "当前新会话已强制开启（点击改为静音）",
  composerDraftForcedOff: "当前新会话已静音跳过（点击恢复自动）",
  composerDraftResetLabel: "重置当前会话策略覆盖",
  composerDraftResetDesc: "清除手动覆盖（{{count}} 项），恢复按默认范围自动匹配",
  composerAgentAttachHint: "点击将预展开后的策略作为附件挂入本轮消息 · {{scope}}",
  composerAgentAttachedHint: "已挂载到本轮消息（点击移除）",
  composerOpenStudioLabel: "打开 Agent 策略工作台…",
  composerOpenStudioDesc: "编辑策略模板、绑定 Paseo Profile 或预览注入结果",

  // Studio sections
  sectionGeneral: "全局总开关与界面语言",
  masterEnabledLabel: "会话启动自动注入（System Prompt）",
  masterEnabledHint:
    "在会话创建或重开时通过 agent.open.before 自动注入匹配策略。即使关闭总开关，仍可通过附件或 /policies 单轮手动挂载。",
  languageLabel: "界面语言",
  languageHint: "自动跟随 Paseo 客户端语言，或手动固定语言。",
  languageAuto: "自动跟随客户端",
  languageEn: "English",
  languageZh: "简体中文",

  sectionPolicies: "行为策略列表（{{count}}）",
  sectionPoliciesHint:
    "每条策略可按 Provider、工作区路径与主/子 Agent 角色精准匹配；模板中的 Profile 槽位会在服务端预展开为 create_agent 参数，省去模型额外查询。",
  addPresetMonitor: "+ 耗时监控委托",
  addPresetSpecialist: "+ 专家 Profile 委派",
  addPresetCustom: "+ 通用行为策略",
  resetDefaultsBtn: "恢复初始默认",

  // Policy card
  badgeRootOnly: "仅顶层主 Agent",
  badgeSubagentsOnly: "仅子 Agent",
  badgeAllRoles: "全部会话",
  badgeAllProviders: "全部 Provider (*)",
  badgePriority: "优先级 {{priority}}",
  badgeComposer: "输入框可控",
  quickProfileSlotLabel: "绑定 Profile ({{slot}})",
  profileUnboundOption: "未固定绑定（由模型调 list_profiles 自选）",
  profileMissingTag: "{{name}}（当前主机不存在，按名称跨机待匹配）",
  btnEdit: "编辑",
  btnDuplicate: "复制",
  btnDelete: "删除",
  emptyPoliciesHint: "当前暂无策略，点击上方按钮从预设快速添加。",

  // Editor modal
  modalCreateTitle: "新建行为策略",
  modalEditTitle: "编辑策略：{{name}}",
  fieldName: "策略名称",
  fieldId: "策略 ID（仅限字母、数字、- 或 _）",
  fieldDescription: "简要说明",
  fieldPriority: "注入优先级（数字越小越靠前）",
  fieldEnabled: "默认启用该策略",
  fieldEnabledHint: "命中生效范围时自动注入到会话 System Prompt。",
  fieldComposerControl: "在输入框工具栏显示快捷控制",
  fieldComposerControlHint: "新建会话时可单会话覆盖开关；已打开的老会话可一键挂载为本轮策略附件。",
  fieldAgentRole: "生效会话层级（防套娃关键项）",
  roleRootOnly: "仅顶层主 Agent（推荐 — 防止被派出的子 Agent 递归套娃）",
  roleSubagentsOnly: "仅 Paseo 子 Agent",
  roleAll: "全部会话（主 Agent + 子 Agent）",
  fieldProviders: "适用 Provider",
  fieldProvidersHint: "点击标签快速切换，或输入逗号分隔的 Provider ID（`*` 表示全部）。",
  fieldWorkspacePatterns: "工作区目录过滤（可选，每行一条）",
  fieldWorkspacePatternsHint:
    "留空表示所有工作区生效。支持目录子串（如 `afu-memory`）、通配符（`*/video-*`）、绝对路径前缀及 `!排除规则`。",
  sectionProfileSlots: "Profile 槽位绑定",
  sectionProfileSlotsHint:
    "在模板中用双花括号写 profile:槽位名 即可引用；服务端优先按 ID 匹配，跨机器 Fleet Sync 同步后自动按 Profile 名称兜底匹配并展开为 create_agent 参数。",
  addSlotPlaceholder: "新槽位名（例如 monitor）",
  addBtn: "添加",
  removeBtn: "移除",
  sectionVars: "可配置文本变量",
  sectionVarsHint: "把经常调整的场景清单、约束列表抽成双花括号 var:变量名，避免每次直接改长模板。",
  addVarPlaceholder: "新变量名（例如 delegated_scenes）",
  sectionTemplate: "策略提示词模板（Markdown）",
  sectionTemplateHint:
    "可用双花括号占位符：profile:<槽位>、var:<变量>、agent.provider、agent.cwd、agent.workspaceId、agent.id。",
  btnCancel: "取消",
  btnSavePolicy: "保存策略",
  validationIdError: "策略 ID 必须唯一，且仅包含字母、数字、'-' 或 '_'。",
  validationRequiredError: "策略名称、ID 和提示词模板均不能为空。",

  // Live preview section
  sectionPreview: "实时注入效果预览",
  previewProviderLabel: "测试 Provider",
  previewCwdLabel: "测试工作目录 (cwd)",
  previewSubagentLabel: "模拟子 Agent 身份（含 paseo.parent-agent-id）",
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

import {
  type PluginScreenProps,
  type PluginSurfaceProps,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  Loading,
  Modal,
  ScrollView,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
  copyText,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type HostProfileSummary,
  inspectEnvironmentRpc,
  previewPoliciesRpc,
} from "../shared/contracts";
import {
  type AgentPoliciesSettings,
  POLICY_PRESETS,
  type PolicyAgentRole,
  type PolicyProfileRef,
  type PolicyRule,
  agentPoliciesSettings,
  policyRuleSchema,
} from "../shared/settings";
import { type MessageKey, usePoliciesI18n } from "./i18n";
import { extractTemplateSlots } from "./overrides";

function makeUniquePolicyId(baseId: string, existingIds: Set<string>): string {
  const clean = baseId
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "custom-policy";
  if (!existingIds.has(clean)) return clean;
  let counter = 2;
  while (existingIds.has(`${clean}-${counter}`)) {
    counter += 1;
  }
  return `${clean}-${counter}`;
}

function cloneRule(rule: PolicyRule): PolicyRule {
  return {
    ...rule,
    scope: {
      ...rule.scope,
      providers: [...rule.scope.providers],
      workspacePatterns: [...rule.scope.workspacePatterns],
    },
    bindings: {
      profiles: Object.fromEntries(
        Object.entries(rule.bindings.profiles).map(([k, v]) => [k, { ...v }]),
      ),
      vars: { ...rule.bindings.vars },
    },
  };
}

function resolveDropdownProfileValue(
  ref: PolicyProfileRef | undefined,
  profiles: readonly HostProfileSummary[],
): {
  currentValue: string;
  missingLabel: string | null;
} {
  const id = ref?.id?.trim() ?? "";
  const name = ref?.name?.trim() ?? "";
  if (!id && !name) {
    return { currentValue: "", missingLabel: null };
  }
  if (id) {
    const byId = profiles.find((p) => p.id === id);
    if (byId) return { currentValue: byId.id, missingLabel: null };
  }
  if (name) {
    const lower = name.toLowerCase();
    const byName = profiles.find((p) => p.name.toLowerCase() === lower);
    if (byName) return { currentValue: byName.id, missingLabel: null };
  }
  const label = name || id;
  return {
    currentValue: `__missing__:${label}`,
    missingLabel: label,
  };
}

interface StudioInnerProps {
  theme: PluginSurfaceProps["theme"];
  layout: PluginSurfaceProps["layout"];
  hostId: string;
  initialProvider?: string;
  initialCwd?: string;
}

function PolicyStudioInner({
  theme,
  layout,
  hostId,
  initialProvider,
  initialCwd,
}: StudioInnerProps) {
  const settingsState = useSettings(agentPoliciesSettings);
  const inspectEnv = useRpc(inspectEnvironmentRpc);
  const previewPolicies = useRpc(previewPoliciesRpc);
  const toast = useToast();
  const { t } = usePoliciesI18n();
  const colors = theme.colors;

  const [previewProvider, setPreviewProvider] = useState(
    initialProvider?.trim() || "better-paseo-antigravity",
  );
  const [previewCwd, setPreviewCwd] = useState(initialCwd?.trim() || "");
  const [previewIsSubagent, setPreviewIsSubagent] = useState(false);

  useEffect(() => {
    if (initialProvider?.trim()) setPreviewProvider(initialProvider.trim());
  }, [initialProvider]);

  useEffect(() => {
    if (initialCwd?.trim()) setPreviewCwd(initialCwd.trim());
  }, [initialCwd]);

  const envQuery = useQuery({
    queryKey: ["paseo-agent-policies", "env", hostId, previewCwd],
    queryFn: () => inspectEnv(previewCwd ? { cwd: previewCwd } : {}),
  });

  const hostProfiles = envQuery.data?.profiles ?? [];
  const hostProviders = envQuery.data?.providers ?? [];

  const readyRevision = settingsState.status === "ready" ? settingsState.revision : "";

  const previewQuery = useQuery({
    queryKey: [
      "paseo-agent-policies",
      "preview",
      hostId,
      readyRevision,
      previewProvider,
      previewCwd,
      previewIsSubagent,
    ],
    enabled: settingsState.status === "ready",
    queryFn: () =>
      previewPolicies({
        provider: previewProvider || "better-paseo-antigravity",
        cwd: previewCwd,
        workspaceId: null,
        agentId: "preview-agent",
        isSubagent: previewIsSubagent,
        overrides: {},
      }),
  });

  // Modal editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingOriginalId, setEditingOriginalId] = useState<string | null>(null);
  const [draft, setDraft] = useState<PolicyRule | null>(null);
  const [providersInputText, setProvidersInputText] = useState("");
  const [workspaceInputText, setWorkspaceInputText] = useState("");
  const [priorityInputText, setPriorityInputText] = useState("100");
  const [newProfileSlotKey, setNewProfileSlotKey] = useState("");
  const [newVarKey, setNewVarKey] = useState("");
  const [editorError, setEditorError] = useState<string | null>(null);

  const openEditorForRule = useCallback((rule: PolicyRule, isNew: boolean) => {
    const copy = cloneRule(rule);
    setEditingOriginalId(isNew ? null : rule.id);
    setDraft(copy);
    setProvidersInputText(copy.scope.providers.join(", "));
    setWorkspaceInputText(copy.scope.workspacePatterns.join("\n"));
    setPriorityInputText(String(copy.priority));
    setNewProfileSlotKey("");
    setNewVarKey("");
    setEditorError(null);
    setEditorOpen(true);
  }, []);

  const draftDetectedSlots = useMemo(() => {
    if (!draft) return { profileSlots: [] as string[], varKeys: [] as string[] };
    const extracted = extractTemplateSlots(draft.template);
    const profileSet = new Set([
      ...Object.keys(draft.bindings.profiles),
      ...extracted.profileSlots,
    ]);
    const varSet = new Set([
      ...Object.keys(draft.bindings.vars),
      ...extracted.varKeys,
    ]);
    return {
      profileSlots: [...profileSet],
      varKeys: [...varSet],
    };
  }, [draft]);

  const providerQuickChips = useMemo(() => {
    const seen = new Set<string>(["*", "better-paseo-antigravity", "antigravity", "claude", "codex", "opencode"]);
    for (const p of hostProviders) {
      if (p.provider) seen.add(p.provider);
    }
    return [...seen];
  }, [hostProviders]);

  if (settingsState.status === "loading") {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
        <Loading />
      </View>
    );
  }

  if (settingsState.status !== "ready") {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0, padding: 20 }}>
        <Text style={{ color: colors.statusDanger, fontSize: 13 }}>
          {t("settingsLoadError", { error: settingsState.error })}
        </Text>
      </View>
    );
  }

  const values = settingsState.values;
  const revision = settingsState.revision;

  const persistSettings = async (nextValues: AgentPoliciesSettings, silent = false) => {
    const ok = await settingsState.save(nextValues, revision);
    if (!ok) {
      toast.error(t("saveFailed"));
      return false;
    }
    if (!silent) {
      toast.show(t("savedToast"), { variant: "success" });
    }
    return true;
  };

  const handleAddFromPreset = (presetIndex: number) => {
    const preset = POLICY_PRESETS[presetIndex] ?? POLICY_PRESETS[0];
    if (!preset) return;
    const existingIds = new Set(values.policies.map((p) => p.id));
    const fresh = cloneRule(preset.defaultRule);
    fresh.id = makeUniquePolicyId(fresh.id, existingIds);
    fresh.enabled = true;
    openEditorForRule(fresh, true);
  };

  const handleDuplicateRule = (rule: PolicyRule) => {
    const existingIds = new Set(values.policies.map((p) => p.id));
    const copy = cloneRule(rule);
    copy.id = makeUniquePolicyId(`${rule.id}-copy`, existingIds);
    copy.name = `${rule.name} (Copy)`;
    openEditorForRule(copy, true);
  };

  const handleDeleteRule = (id: string) => {
    const nextPolicies = values.policies.filter((p) => p.id !== id);
    void persistSettings({ ...values, policies: nextPolicies });
  };

  const handleToggleRuleEnabled = (id: string, enabled: boolean) => {
    const nextPolicies = values.policies.map((p) => (p.id === id ? { ...p, enabled } : p));
    void persistSettings({ ...values, policies: nextPolicies }, true);
  };

  const handleQuickProfileChange = (policyId: string, slot: string, selectedValue: string) => {
    if (selectedValue.startsWith("__missing__:")) return;
    const matchedProfile = hostProfiles.find((p) => p.id === selectedValue);
    const nextRef: PolicyProfileRef = matchedProfile
      ? { id: matchedProfile.id, name: matchedProfile.name }
      : { id: "", name: "" };

    const nextPolicies = values.policies.map((p) => {
      if (p.id !== policyId) return p;
      return {
        ...p,
        bindings: {
          ...p.bindings,
          profiles: {
            ...p.bindings.profiles,
            [slot]: nextRef,
          },
        },
      };
    });
    void persistSettings({ ...values, policies: nextPolicies });
  };

  const handleSaveEditorDraft = async () => {
    if (!draft) return;
    const trimmedId = draft.id.trim();
    const trimmedName = draft.name.trim();
    const trimmedTemplate = draft.template.trim();

    if (!trimmedId || !trimmedName || !trimmedTemplate) {
      setEditorError(t("validationRequiredError"));
      return;
    }

    const otherIds = new Set(
      values.policies
        .filter((p) => p.id !== editingOriginalId)
        .map((p) => p.id.toLowerCase()),
    );
    if (otherIds.has(trimmedId.toLowerCase())) {
      setEditorError(t("validationIdError"));
      return;
    }

    const parsedProviders = providersInputText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedWorkspaces = workspaceInputText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedPriority = Number.parseInt(priorityInputText.trim(), 10);

    const candidate: PolicyRule = {
      ...draft,
      id: trimmedId,
      name: trimmedName,
      description: draft.description.trim(),
      priority: Number.isFinite(parsedPriority) ? Math.max(-1000, Math.min(10000, parsedPriority)) : 100,
      scope: {
        ...draft.scope,
        providers: parsedProviders.length > 0 ? parsedProviders : ["*"],
        workspacePatterns: parsedWorkspaces,
      },
      template: trimmedTemplate,
    };

    const validated = policyRuleSchema.safeParse(candidate);
    if (!validated.success) {
      setEditorError(validated.error.issues[0]?.message ?? t("validationIdError"));
      return;
    }

    const nextPolicies =
      editingOriginalId === null
        ? [...values.policies, validated.data]
        : values.policies.map((p) => (p.id === editingOriginalId ? validated.data : p));

    const ok = await persistSettings({ ...values, policies: nextPolicies });
    if (ok) {
      setEditorOpen(false);
    }
  };

  const toggleProviderChipInDraft = (chip: string) => {
    if (!draft) return;
    const current = providersInputText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    let next: string[];
    if (chip === "*") {
      next = ["*"];
    } else {
      const withoutWildcard = current.filter((c) => c !== "*");
      if (withoutWildcard.includes(chip)) {
        next = withoutWildcard.filter((c) => c !== chip);
      } else {
        next = [...withoutWildcard, chip];
      }
      if (next.length === 0) next = ["*"];
    }
    setProvidersInputText(next.join(", "));
  };

  const buildProfileSelectOptions = (ref: PolicyProfileRef | undefined) => {
    const resolved = resolveDropdownProfileValue(ref, hostProfiles);
    const options: { label: string; value: string }[] = [
      { label: t("profileUnboundOption"), value: "" },
    ];
    if (resolved.missingLabel) {
      options.push({
        label: t("profileMissingTag", { name: resolved.missingLabel }),
        value: resolved.currentValue,
      });
    }
    for (const p of hostProfiles) {
      const spec = p.model ? `${p.provider}/${p.model}` : p.provider;
      options.push({
        label: `${p.name} (${spec})`,
        value: p.id,
      });
    }
    return { currentValue: resolved.currentValue, options };
  };

  const roleBadgeLabel = (role: PolicyAgentRole) => {
    if (role === "root-only") return t("badgeRootOnly");
    if (role === "subagents-only") return t("badgeSubagentsOnly");
    return t("badgeAllRoles");
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{
        padding: layout.compact ? 14 : 24,
        gap: 22,
        maxWidth: 860,
        width: "100%",
        alignSelf: "center",
      }}
    >
      {/* 1. Master Switch & Language */}
      <SettingsSection title={t("sectionGeneral")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("masterEnabledLabel")}
            hint={t("masterEnabledHint")}
            value={values.enabled}
            disabled={settingsState.saving}
            onValueChange={(enabled) => void persistSettings({ ...values, enabled }, true)}
          />
          <SettingsSelect
            label={t("languageLabel")}
            hint={t("languageHint")}
            value={values.language}
            disabled={settingsState.saving}
            options={[
              { label: t("languageAuto"), value: "auto" },
              { label: t("languageEn"), value: "en" },
              { label: t("languageZh"), value: "zh-CN" },
            ]}
            onValueChange={(language) => void persistSettings({ ...values, language }, true)}
          />
        </SettingsCard>
      </SettingsSection>

      {/* 2. Behavioral Policies List */}
      <SettingsSection title={t("sectionPolicies", { count: values.policies.length })}>
        <View style={{ gap: 12 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
            {t("sectionPoliciesHint")}
          </Text>

          {/* Preset action bar */}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Pressable
              accessibilityRole="button"
              disabled={settingsState.saving}
              onPress={() => handleAddFromPreset(0)}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 8,
                backgroundColor: colors.accent,
              }}
            >
              <Text style={{ color: colors.accentForeground, fontSize: 12, fontWeight: "600" }}>
                {t("addPresetMonitor")}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              disabled={settingsState.saving}
              onPress={() => handleAddFromPreset(1)}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 8,
                backgroundColor: colors.surface2,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "500" }}>
                {t("addPresetSpecialist")}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              disabled={settingsState.saving}
              onPress={() => handleAddFromPreset(2)}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 8,
                backgroundColor: colors.surface2,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "500" }}>
                {t("addPresetCustom")}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              disabled={settingsState.saving}
              onPress={() => {
                void settingsState.reset().then((ok) => {
                  if (ok) toast.show(t("resetToast"), { variant: "info" });
                  else toast.error(t("saveFailed"));
                });
              }}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 8,
                backgroundColor: colors.surface1,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                {t("resetDefaultsBtn")}
              </Text>
            </Pressable>
          </View>

          {values.policies.length === 0 ? (
            <SettingsCard>
              <View style={{ padding: 16 }}>
                <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>
                  {t("emptyPoliciesHint")}
                </Text>
              </View>
            </SettingsCard>
          ) : (
            values.policies.map((rule) => {
              const extracted = extractTemplateSlots(rule.template);
              const cardProfileSlots = [
                ...new Set([
                  ...Object.keys(rule.bindings.profiles),
                  ...extracted.profileSlots,
                ]),
              ];
              const providerText =
                rule.scope.providers.length === 0 || rule.scope.providers.includes("*")
                  ? t("badgeAllProviders")
                  : rule.scope.providers.join(", ");

              return (
                <SettingsCard key={rule.id}>
                  <SettingsSwitch
                    label={rule.name}
                    hint={rule.description || rule.id}
                    value={rule.enabled}
                    disabled={settingsState.saving}
                    onValueChange={(enabled) => handleToggleRuleEnabled(rule.id, enabled)}
                  />

                  {/* Scope & metadata pills */}
                  <View
                    style={{
                      paddingHorizontal: 16,
                      paddingBottom: 12,
                      flexDirection: "row",
                      flexWrap: "wrap",
                      gap: 6,
                    }}
                  >
                    <View
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 6,
                        backgroundColor: colors.surface2,
                      }}
                    >
                      <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                        ID: {rule.id}
                      </Text>
                    </View>
                    <View
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 6,
                        backgroundColor: colors.surface2,
                      }}
                    >
                      <Text style={{ color: colors.foreground, fontSize: 11 }}>
                        {providerText}
                      </Text>
                    </View>
                    <View
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 6,
                        backgroundColor: colors.surface2,
                      }}
                    >
                      <Text style={{ color: colors.statusSuccess, fontSize: 11 }}>
                        {roleBadgeLabel(rule.scope.agentRole)}
                      </Text>
                    </View>
                    <View
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 6,
                        backgroundColor: colors.surface2,
                      }}
                    >
                      <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                        {t("badgePriority", { priority: rule.priority })}
                      </Text>
                    </View>
                    {rule.scope.composerControl ? (
                      <View
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: 6,
                          backgroundColor: colors.surface2,
                        }}
                      >
                        <Text style={{ color: colors.accent, fontSize: 11 }}>
                          {t("badgeComposer")}
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  {/* Inline quick Profile selector for each profile slot */}
                  {cardProfileSlots.map((slot) => {
                    const { currentValue, options } = buildProfileSelectOptions(
                      rule.bindings.profiles[slot],
                    );
                    return (
                      <SettingsSelect
                        key={slot}
                        label={t("quickProfileSlotLabel", { slot })}
                        value={currentValue}
                        disabled={settingsState.saving}
                        options={options}
                        onValueChange={(val) => handleQuickProfileChange(rule.id, slot, val)}
                      />
                    );
                  })}

                  {/* Action row */}
                  <View
                    style={{
                      paddingHorizontal: 16,
                      paddingVertical: 10,
                      borderTopWidth: 1,
                      borderTopColor: colors.border,
                      flexDirection: "row",
                      justifyContent: "flex-end",
                      gap: 10,
                    }}
                  >
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => openEditorForRule(rule, false)}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: 6,
                        backgroundColor: colors.surface2,
                      }}
                    >
                      <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "500" }}>
                        {t("btnEdit")}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => handleDuplicateRule(rule)}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: 6,
                        backgroundColor: colors.surface2,
                      }}
                    >
                      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                        {t("btnDuplicate")}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => handleDeleteRule(rule.id)}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: 6,
                        backgroundColor: colors.surface2,
                      }}
                    >
                      <Text style={{ color: colors.statusDanger, fontSize: 12 }}>
                        {t("btnDelete")}
                      </Text>
                    </Pressable>
                  </View>
                </SettingsCard>
              );
            })
          )}
        </View>
      </SettingsSection>

      {/* 3. Live Injection Preview */}
      <SettingsSection title={t("sectionPreview")}>
        <SettingsCard>
          <SettingsRow label={t("previewProviderLabel")}>
            <TextInput
              value={previewProvider}
              onChangeText={setPreviewProvider}
              placeholder="better-paseo-antigravity"
              placeholderTextColor={colors.foregroundMuted}
              style={{
                minWidth: layout.compact ? 160 : 240,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                color: colors.foreground,
                fontSize: 12,
              }}
            />
          </SettingsRow>

          <SettingsRow label={t("previewCwdLabel")}>
            <TextInput
              value={previewCwd}
              onChangeText={setPreviewCwd}
              placeholder="/Users/apple/dev_projects/afu-memory"
              placeholderTextColor={colors.foregroundMuted}
              style={{
                minWidth: layout.compact ? 160 : 240,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                color: colors.foreground,
                fontSize: 12,
              }}
            />
          </SettingsRow>

          <SettingsSwitch
            label={t("previewSubagentLabel")}
            value={previewIsSubagent}
            onValueChange={setPreviewIsSubagent}
          />

          <View style={{ padding: 16, gap: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
            {/* Per-policy status pills */}
            {previewQuery.data?.items && previewQuery.data.items.length > 0 ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {previewQuery.data.items.map((item) => {
                  const reasonKey = `reason_${item.reason}` as MessageKey;
                  return (
                    <View
                      key={item.id}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 6,
                        backgroundColor: colors.surface2,
                        borderWidth: 1,
                        borderColor: item.matched ? colors.statusSuccess : colors.border,
                      }}
                    >
                      <Text
                        style={{
                          color: item.matched ? colors.statusSuccess : colors.foregroundMuted,
                          fontSize: 11,
                        }}
                      >
                        {item.matched ? "✓ " : "○ "}
                        {item.name} · {t(reasonKey)}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ) : null}

            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                {previewQuery.data?.injectedPrompt
                  ? t("previewMatchedSummary", { count: previewQuery.data.matchedCount })
                  : t("previewNoMatch")}
              </Text>

              <View style={{ flexDirection: "row", gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void previewQuery.refetch()}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 6,
                    backgroundColor: colors.surface2,
                  }}
                >
                  <Text style={{ color: colors.foreground, fontSize: 11 }}>
                    {t("previewRunBtn")}
                  </Text>
                </Pressable>

                {previewQuery.data?.injectedPrompt ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      void copyText(previewQuery.data?.injectedPrompt ?? "")
                        .then(() => toast.show(t("copiedToast"), { variant: "success" }))
                        .catch(() => toast.error(t("copyFailedToast")));
                    }}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 5,
                      borderRadius: 6,
                      backgroundColor: colors.accent,
                    }}
                  >
                    <Text style={{ color: colors.accentForeground, fontSize: 11, fontWeight: "600" }}>
                      {t("previewCopyBtn")}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </View>

            {previewQuery.data?.injectedPrompt ? (
              <View
                style={{
                  padding: 12,
                  borderRadius: 8,
                  backgroundColor: colors.surface1,
                  borderWidth: 1,
                  borderColor: colors.border,
                }}
              >
                <Text
                  selectable
                  style={{
                    color: colors.foreground,
                    fontSize: 12,
                    lineHeight: 18,
                  }}
                >
                  {previewQuery.data.injectedPrompt}
                </Text>
              </View>
            ) : null}
          </View>
        </SettingsCard>
      </SettingsSection>

      {/* 4. Full Policy Editor Modal */}
      <Modal
        open={editorOpen}
        onOpenChange={setEditorOpen}
        title={
          editingOriginalId === null
            ? t("modalCreateTitle")
            : t("modalEditTitle", { name: draft?.name ?? editingOriginalId })
        }
      >
        <Modal.Content>
          {draft ? (
            <View style={{ gap: 16 }}>
              {editorError ? (
                <View
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    backgroundColor: colors.surface2,
                    borderWidth: 1,
                    borderColor: colors.statusDanger,
                  }}
                >
                  <Text style={{ color: colors.statusDanger, fontSize: 12 }}>{editorError}</Text>
                </View>
              ) : null}

              {/* Name & ID */}
              <View style={{ gap: 6 }}>
                <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  {t("fieldName")}
                </Text>
                <TextInput
                  value={draft.name}
                  onChangeText={(name) => setDraft({ ...draft, name })}
                  placeholder="耗时监控委托（防打断）"
                  placeholderTextColor={colors.foregroundMuted}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface1,
                    color: colors.foreground,
                    fontSize: 13,
                  }}
                />
              </View>

              <View
                style={{
                  flexDirection: layout.compact ? "column" : "row",
                  gap: 12,
                }}
              >
                <View style={{ flex: 2, gap: 6 }}>
                  <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                    {t("fieldId")}
                  </Text>
                  <TextInput
                    value={draft.id}
                    onChangeText={(id) => setDraft({ ...draft, id })}
                    placeholder="delegate-long-monitors"
                    placeholderTextColor={colors.foregroundMuted}
                    autoCapitalize="none"
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.surface1,
                      color: colors.foreground,
                      fontSize: 13,
                    }}
                  />
                </View>

                <View style={{ flex: 1, gap: 6 }}>
                  <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                    {t("fieldPriority")}
                  </Text>
                  <TextInput
                    value={priorityInputText}
                    onChangeText={setPriorityInputText}
                    keyboardType="numeric"
                    placeholder="100"
                    placeholderTextColor={colors.foregroundMuted}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.surface1,
                      color: colors.foreground,
                      fontSize: 13,
                    }}
                  />
                </View>
              </View>

              <View style={{ gap: 6 }}>
                <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  {t("fieldDescription")}
                </Text>
                <TextInput
                  value={draft.description}
                  onChangeText={(description) => setDraft({ ...draft, description })}
                  placeholderTextColor={colors.foregroundMuted}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface1,
                    color: colors.foreground,
                    fontSize: 13,
                  }}
                />
              </View>

              {/* Switches & Agent Hierarchy */}
              <SettingsCard>
                <SettingsSwitch
                  label={t("fieldEnabled")}
                  hint={t("fieldEnabledHint")}
                  value={draft.enabled}
                  onValueChange={(enabled) => setDraft({ ...draft, enabled })}
                />
                <SettingsSwitch
                  label={t("fieldComposerControl")}
                  hint={t("fieldComposerControlHint")}
                  value={draft.scope.composerControl}
                  onValueChange={(composerControl) =>
                    setDraft({
                      ...draft,
                      scope: { ...draft.scope, composerControl },
                    })
                  }
                />
                <SettingsSelect
                  label={t("fieldAgentRole")}
                  value={draft.scope.agentRole}
                  options={[
                    { label: t("roleRootOnly"), value: "root-only" },
                    { label: t("roleSubagentsOnly"), value: "subagents-only" },
                    { label: t("roleAll"), value: "all" },
                  ]}
                  onValueChange={(agentRole) =>
                    setDraft({
                      ...draft,
                      scope: { ...draft.scope, agentRole },
                    })
                  }
                />
              </SettingsCard>

              {/* Providers */}
              <View style={{ gap: 6 }}>
                <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  {t("fieldProviders")}
                </Text>
                <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                  {t("fieldProvidersHint")}
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {providerQuickChips.map((chip) => {
                    const selectedList = providersInputText
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean);
                    const active = selectedList.includes(chip);
                    return (
                      <Pressable
                        key={chip}
                        accessibilityRole="button"
                        onPress={() => toggleProviderChipInDraft(chip)}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: 6,
                          backgroundColor: active ? colors.accent : colors.surface2,
                          borderWidth: 1,
                          borderColor: active ? colors.accent : colors.border,
                        }}
                      >
                        <Text
                          style={{
                            color: active ? colors.accentForeground : colors.foreground,
                            fontSize: 11,
                            fontWeight: active ? "600" : "400",
                          }}
                        >
                          {chip === "*" ? "* (All)" : chip}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <TextInput
                  value={providersInputText}
                  onChangeText={setProvidersInputText}
                  autoCapitalize="none"
                  placeholder="better-paseo-antigravity, antigravity"
                  placeholderTextColor={colors.foregroundMuted}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface1,
                    color: colors.foreground,
                    fontSize: 12,
                  }}
                />
              </View>

              {/* Workspace filters */}
              <View style={{ gap: 6 }}>
                <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  {t("fieldWorkspacePatterns")}
                </Text>
                <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                  {t("fieldWorkspacePatternsHint")}
                </Text>
                <TextInput
                  value={workspaceInputText}
                  onChangeText={setWorkspaceInputText}
                  multiline
                  autoCapitalize="none"
                  placeholder={"afu-memory\n*/video-workbench*"}
                  placeholderTextColor={colors.foregroundMuted}
                  style={{
                    minHeight: 64,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface1,
                    color: colors.foreground,
                    fontSize: 12,
                    textAlignVertical: "top",
                  }}
                />
              </View>

              {/* Dynamic Profile Bindings */}
              <View style={{ gap: 8 }}>
                <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  {t("sectionProfileSlots")}
                </Text>
                <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                  {t("sectionProfileSlotsHint")}
                </Text>

                {draftDetectedSlots.profileSlots.length > 0 ? (
                  <SettingsCard>
                    {draftDetectedSlots.profileSlots.map((slot) => {
                      const { currentValue, options } = buildProfileSelectOptions(
                        draft.bindings.profiles[slot],
                      );
                      return (
                        <SettingsSelect
                          key={slot}
                          label={`{{profile:${slot}}}`}
                          value={currentValue}
                          options={options}
                          onValueChange={(val) => {
                            if (val.startsWith("__missing__:")) return;
                            const found = hostProfiles.find((p) => p.id === val);
                            setDraft({
                              ...draft,
                              bindings: {
                                ...draft.bindings,
                                profiles: {
                                  ...draft.bindings.profiles,
                                  [slot]: found
                                    ? { id: found.id, name: found.name }
                                    : { id: "", name: "" },
                                },
                              },
                            });
                          }}
                        />
                      );
                    })}
                  </SettingsCard>
                ) : null}

                <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                  <TextInput
                    value={newProfileSlotKey}
                    onChangeText={setNewProfileSlotKey}
                    autoCapitalize="none"
                    placeholder={t("addSlotPlaceholder")}
                    placeholderTextColor={colors.foregroundMuted}
                    style={{
                      flex: 1,
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.surface1,
                      color: colors.foreground,
                      fontSize: 12,
                    }}
                  />
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      const clean = newProfileSlotKey.trim().replace(/[^a-zA-Z0-9_.-]/g, "");
                      if (!clean) return;
                      setDraft({
                        ...draft,
                        bindings: {
                          ...draft.bindings,
                          profiles: {
                            ...draft.bindings.profiles,
                            [clean]: draft.bindings.profiles[clean] ?? { id: "", name: "" },
                          },
                        },
                      });
                      setNewProfileSlotKey("");
                    }}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 7,
                      borderRadius: 6,
                      backgroundColor: colors.surface2,
                    }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: 12 }}>{t("addBtn")}</Text>
                  </Pressable>
                </View>
              </View>

              {/* Dynamic Configurable Variables */}
              <View style={{ gap: 8 }}>
                <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  {t("sectionVars")}
                </Text>
                <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                  {t("sectionVarsHint")}
                </Text>

                {draftDetectedSlots.varKeys.map((varKey) => (
                  <View
                    key={varKey}
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      backgroundColor: colors.surface1,
                      borderWidth: 1,
                      borderColor: colors.border,
                      gap: 6,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>
                        {`{{var:${varKey}}}`}
                      </Text>
                      {varKey in draft.bindings.vars &&
                      !draft.template.includes(`{{var:${varKey}`) ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            const nextVars = { ...draft.bindings.vars };
                            delete nextVars[varKey];
                            setDraft({
                              ...draft,
                              bindings: { ...draft.bindings, vars: nextVars },
                            });
                          }}
                        >
                          <Text style={{ color: colors.statusDanger, fontSize: 11 }}>
                            {t("removeBtn")}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>

                    <TextInput
                      value={draft.bindings.vars[varKey] ?? ""}
                      onChangeText={(val) =>
                        setDraft({
                          ...draft,
                          bindings: {
                            ...draft.bindings,
                            vars: {
                              ...draft.bindings.vars,
                              [varKey]: val,
                            },
                          },
                        })
                      }
                      multiline
                      style={{
                        minHeight: 76,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: colors.border,
                        backgroundColor: colors.surface0,
                        color: colors.foreground,
                        fontSize: 12,
                        textAlignVertical: "top",
                      }}
                    />
                  </View>
                ))}

                <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                  <TextInput
                    value={newVarKey}
                    onChangeText={setNewVarKey}
                    autoCapitalize="none"
                    placeholder={t("addVarPlaceholder")}
                    placeholderTextColor={colors.foregroundMuted}
                    style={{
                      flex: 1,
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.surface1,
                      color: colors.foreground,
                      fontSize: 12,
                    }}
                  />
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      const clean = newVarKey.trim().replace(/[^a-zA-Z0-9_.-]/g, "");
                      if (!clean) return;
                      setDraft({
                        ...draft,
                        bindings: {
                          ...draft.bindings,
                          vars: {
                            ...draft.bindings.vars,
                            [clean]: draft.bindings.vars[clean] ?? "",
                          },
                        },
                      });
                      setNewVarKey("");
                    }}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 7,
                      borderRadius: 6,
                      backgroundColor: colors.surface2,
                    }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: 12 }}>{t("addBtn")}</Text>
                  </Pressable>
                </View>
              </View>

              {/* Prompt Template */}
              <View style={{ gap: 6 }}>
                <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  {t("sectionTemplate")}
                </Text>
                <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                  {t("sectionTemplateHint")}
                </Text>
                <TextInput
                  value={draft.template}
                  onChangeText={(template) => setDraft({ ...draft, template })}
                  multiline
                  style={{
                    minHeight: 190,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface1,
                    color: colors.foreground,
                    fontSize: 12,
                    lineHeight: 18,
                    textAlignVertical: "top",
                  }}
                />
              </View>

              {/* Save / Cancel Footer */}
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "flex-end",
                  gap: 10,
                  paddingTop: 6,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setEditorOpen(false)}
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderRadius: 8,
                    backgroundColor: colors.surface2,
                  }}
                >
                  <Text style={{ color: colors.foreground, fontSize: 13 }}>
                    {t("btnCancel")}
                  </Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  disabled={settingsState.saving}
                  onPress={() => void handleSaveEditorDraft()}
                  style={{
                    paddingHorizontal: 16,
                    paddingVertical: 8,
                    borderRadius: 8,
                    backgroundColor: colors.accent,
                  }}
                >
                  <Text
                    style={{
                      color: colors.accentForeground,
                      fontSize: 13,
                      fontWeight: "600",
                    }}
                  >
                    {t("btnSavePolicy")}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </Modal.Content>
      </Modal>
    </ScrollView>
  );
}

export function AgentPoliciesSettingsScreen({ theme, layout, host }: PluginSurfaceProps) {
  return <PolicyStudioInner theme={theme} layout={layout} hostId={host.id} />;
}

export function AgentPoliciesStudioScreen({ theme, layout, host, params }: PluginScreenProps) {
  return (
    <PolicyStudioInner
      theme={theme}
      layout={layout}
      hostId={host.id}
      initialProvider={params.provider}
      initialCwd={params.cwd}
    />
  );
}

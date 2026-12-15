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
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type HostProfileSummary,
  inspectAgyHookRpc,
  inspectEnvironmentRpc,
  previewPoliciesRpc,
  readLocalOverridesRpc,
  syncAgyHookRpc,
  writeLocalOverridesRpc,
} from "../shared/contracts";
import {
  type AgentPoliciesSettings,
  DEFAULT_PSTACK_FILE_PATTERNS,
  DEFAULT_PSTACK_PROMPT_PATTERNS,
  EMPTY_LOCAL_HOST_OVERRIDES,
  type LocalHostOverrides,
  type LocalPolicyRuleOverride,
  POLICY_PRESETS,
  type PolicyAgentRole,
  type PolicyDeliveryMode,
  type PolicyPresetDefinition,
  type PolicyProfileRef,
  type PolicyRule,
  agentPoliciesSettings,
  policyRuleSchema,
} from "../shared/settings";
import { type MessageKey, usePoliciesI18n } from "./i18n";
import {
  extractTemplateSlots,
  hasRuleLocalOverride,
  mergeClientEffectiveSettings,
} from "./overrides";

const INHERIT_SENTINEL = "__inherit_shared__";

function makeUniquePolicyId(baseId: string, existingIds: Set<string>): string {
  const clean =
    baseId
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
    delivery: {
      mode: rule.delivery.mode,
      filePatterns: [...rule.delivery.filePatterns],
      promptPatterns: [...rule.delivery.promptPatterns],
    },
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

function encodeTriBool(val: boolean | undefined): "inherit" | "true" | "false" {
  if (val === true) return "true";
  if (val === false) return "false";
  return "inherit";
}

function decodeTriBool(raw: string): boolean | undefined {
  if (raw === "true") return true;
  if (raw === "false") return false;
  return undefined;
}

interface StudioInnerProps {
  theme: PluginSurfaceProps["theme"];
  layout: PluginSurfaceProps["layout"];
  hostId: string;
  hostLabel: string;
  initialProvider?: string;
  initialCwd?: string;
  onOpenFullScreen?: () => void;
}

function PolicyStudioInner({
  theme,
  layout,
  hostId,
  hostLabel,
  initialProvider,
  initialCwd,
  onOpenFullScreen,
}: StudioInnerProps) {
  const settingsState = useSettings(agentPoliciesSettings);
  const inspectEnv = useRpc(inspectEnvironmentRpc);
  const inspectAgyHook = useRpc(inspectAgyHookRpc);
  const syncAgyHook = useRpc(syncAgyHookRpc);
  const readLocalOverrides = useRpc(readLocalOverridesRpc);
  const writeLocalOverrides = useRpc(writeLocalOverridesRpc);
  const previewPolicies = useRpc(previewPoliciesRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const { t } = usePoliciesI18n();
  const colors = theme.colors;

  const [previewProvider, setPreviewProvider] = useState(
    initialProvider?.trim() || "better-paseo-antigravity",
  );
  const [previewCwd, setPreviewCwd] = useState(initialCwd?.trim() || "");
  const [previewIsSubagent, setPreviewIsSubagent] = useState(false);
  const [previewIgnoreLocal, setPreviewIgnoreLocal] = useState(false);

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

  const localQuery = useQuery({
    queryKey: ["paseo-agent-policies", "local-overrides", hostId],
    queryFn: () => readLocalOverrides({}),
  });

  const agyHookQuery = useQuery({
    queryKey: ["paseo-agent-policies", "agy-hook", hostId],
    queryFn: () => inspectAgyHook({}),
  });

  const localOverrides = localQuery.data?.overrides ?? EMPTY_LOCAL_HOST_OVERRIDES;
  const hostDisplayName = localQuery.data?.hostname || hostLabel || "local";
  const localFilePath =
    localQuery.data?.filePath || "~/.config/paseo/agent-policies.local.json";
  const hasAnyLocal =
    localOverrides.enabled !== undefined ||
    Object.keys(localOverrides.policies).length > 0;

  const saveLocalMutation = useMutation({
    mutationFn: (next: LocalHostOverrides) => writeLocalOverrides({ overrides: next }),
    onSuccess: (res) => {
      queryClient.setQueryData(
        ["paseo-agent-policies", "local-overrides", hostId],
        res,
      );
      void queryClient.invalidateQueries({
        queryKey: ["paseo-agent-policies", "local-overrides"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["paseo-agent-policies", "env"],
      });
    },
    onError: () => {
      toast.error(t("saveFailed"));
    },
  });

  const syncAgyHookMutation = useMutation({
    mutationFn: (action: "install" | "remove") => syncAgyHook({ action }),
    onSuccess: (res, action) => {
      queryClient.setQueryData(["paseo-agent-policies", "agy-hook", hostId], res);
      void queryClient.invalidateQueries({
        queryKey: ["paseo-agent-policies", "agy-hook"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["paseo-agent-policies", "local-overrides"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["paseo-agent-policies", "env"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["paseo-agent-policies", "preview"],
      });
      toast.show(
        t(action === "install" ? "agyHookInstalledToast" : "agyHookRemovedToast", {
          host: hostDisplayName,
        }),
        { variant: action === "install" ? "success" : "info" },
      );
    },
    onError: () => {
      toast.error(t("agyHookSyncFailedToast"));
    },
  });

  const hostProfiles = envQuery.data?.profiles ?? [];
  const hostProviders = envQuery.data?.providers ?? [];
  const missingDependencies = useMemo(() => {
    const raw = envQuery.data?.policyDependencies ?? [];
    const seen = new Set<string>();
    return raw.filter((dep) => {
      if (dep.installed) return false;
      const key = `${dep.kind}:${dep.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [envQuery.data?.policyDependencies]);

  const readyRevision = settingsState.status === "ready" ? settingsState.revision : "";
  const localCacheKey = JSON.stringify(localOverrides);

  const previewQuery = useQuery({
    queryKey: [
      "paseo-agent-policies",
      "preview",
      hostId,
      readyRevision,
      localCacheKey,
      previewProvider,
      previewCwd,
      previewIsSubagent,
      previewIgnoreLocal,
    ],
    enabled: settingsState.status === "ready",
    queryFn: () =>
      previewPolicies({
        provider: previewProvider || "better-paseo-antigravity",
        cwd: previewCwd,
        workspaceId: null,
        agentId: "preview-agent",
        isSubagent: previewIsSubagent,
        ignoreLocalOverrides: previewIgnoreLocal,
        overrides: {},
      }),
  });

  // Modal editor state (Shared rule + Local overrides for that rule)
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingOriginalId, setEditingOriginalId] = useState<string | null>(null);
  const [draft, setDraft] = useState<PolicyRule | null>(null);
  const [providersInputText, setProvidersInputText] = useState("");
  const [workspaceInputText, setWorkspaceInputText] = useState("");
  const [filePatternsInputText, setFilePatternsInputText] = useState("");
  const [promptPatternsInputText, setPromptPatternsInputText] = useState("");
  const [priorityInputText, setPriorityInputText] = useState("100");
  const [newProfileSlotKey, setNewProfileSlotKey] = useState("");
  const [newVarKey, setNewVarKey] = useState("");
  const [localVarsDraft, setLocalVarsDraft] = useState<Record<string, string>>({});
  const [localWorkspacesEnabled, setLocalWorkspacesEnabled] = useState(false);
  const [localWorkspacesText, setLocalWorkspacesText] = useState("");
  const [editorError, setEditorError] = useState<string | null>(null);

  const openEditorForRule = useCallback(
    (rule: PolicyRule, isNew: boolean, currentLocal: LocalHostOverrides) => {
      const copy = cloneRule(rule);
      const localPatch = isNew ? undefined : currentLocal.policies[rule.id];
      setEditingOriginalId(isNew ? null : rule.id);
      setDraft(copy);
      setProvidersInputText(copy.scope.providers.join(", "));
      setWorkspaceInputText(copy.scope.workspacePatterns.join("\n"));
      setFilePatternsInputText(copy.delivery.filePatterns.join("\n"));
      setPromptPatternsInputText(copy.delivery.promptPatterns.join("\n"));
      setPriorityInputText(String(copy.priority));
      setNewProfileSlotKey("");
      setNewVarKey("");
      setLocalVarsDraft({ ...(localPatch?.vars ?? {}) });
      setLocalWorkspacesEnabled(localPatch?.workspacePatterns !== undefined);
      setLocalWorkspacesText((localPatch?.workspacePatterns ?? []).join("\n"));
      setEditorError(null);
      setEditorOpen(true);
    },
    [],
  );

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
    const seen = new Set<string>([
      "*",
      "better-paseo-antigravity",
      "better-paseo-antigravity-custom",
      "antigravity",
      "claude",
      "codex",
      "opencode",
    ]);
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
  const effectiveSettings = mergeClientEffectiveSettings(values, localOverrides);
  const busy =
    settingsState.saving || saveLocalMutation.isPending || syncAgyHookMutation.isPending;
  const agyHookStatus = agyHookQuery.data;

  const persistSharedSettings = async (nextValues: AgentPoliciesSettings, silent = false) => {
    const ok = await settingsState.save(nextValues, revision);
    if (!ok) {
      toast.error(t("saveFailed"));
      return false;
    }
    void queryClient.invalidateQueries({
      queryKey: ["paseo-agent-policies", "env"],
    });
    if (!silent) {
      toast.show(t("savedToast"), { variant: "success" });
    }
    return true;
  };

  const updateLocalRulePatch = (
    policyId: string,
    updater: (prev: LocalPolicyRuleOverride) => LocalPolicyRuleOverride | null,
  ) => {
    const prevPatch: LocalPolicyRuleOverride = localOverrides.policies[policyId] ?? {
      profiles: {},
      vars: {},
    };
    const updated = updater({
      ...prevPatch,
      profiles: { ...prevPatch.profiles },
      vars: { ...prevPatch.vars },
    });
    const nextPolicies = { ...localOverrides.policies };
    if (updated === null) {
      delete nextPolicies[policyId];
    } else {
      nextPolicies[policyId] = updated;
    }
    saveLocalMutation.mutate(
      { ...localOverrides, policies: nextPolicies },
      {
        onSuccess: () => {
          toast.show(t("savedLocalToast", { host: hostDisplayName }), { variant: "success" });
        },
      },
    );
  };

  const handleAddFromPreset = (presetId: PolicyPresetDefinition["presetId"]) => {
    const preset = POLICY_PRESETS.find((p) => p.presetId === presetId) ?? POLICY_PRESETS[0];
    if (!preset) return;
    const existingIds = new Set(values.policies.map((p) => p.id));
    const fresh = cloneRule(preset.defaultRule);
    fresh.id = makeUniquePolicyId(fresh.id, existingIds);
    fresh.enabled = true;
    openEditorForRule(fresh, true, localOverrides);
  };

  const handleDuplicateRule = (rule: PolicyRule) => {
    const existingIds = new Set(values.policies.map((p) => p.id));
    const copy = cloneRule(rule);
    copy.id = makeUniquePolicyId(`${rule.id}-copy`, existingIds);
    copy.name = `${rule.name} (Copy)`;
    openEditorForRule(copy, true, localOverrides);
  };

  const handleDeleteRule = (id: string) => {
    const nextPolicies = values.policies.filter((p) => p.id !== id);
    void persistSharedSettings({ ...values, policies: nextPolicies });
    if (id in localOverrides.policies) {
      const nextLocalPolicies = { ...localOverrides.policies };
      delete nextLocalPolicies[id];
      saveLocalMutation.mutate({ ...localOverrides, policies: nextLocalPolicies });
    }
  };

  const handleToggleSharedRuleEnabled = (id: string, enabled: boolean) => {
    const nextPolicies = values.policies.map((p) => (p.id === id ? { ...p, enabled } : p));
    void persistSharedSettings({ ...values, policies: nextPolicies }, true);
  };

  const handleSharedProfileChange = (policyId: string, slot: string, selectedValue: string) => {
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
    void persistSharedSettings({ ...values, policies: nextPolicies });
  };

  const handleLocalProfileChange = (policyId: string, slot: string, selectedValue: string) => {
    if (selectedValue.startsWith("__missing__:")) return;
    updateLocalRulePatch(policyId, (prev) => {
      if (selectedValue === INHERIT_SENTINEL) {
        delete prev.profiles[slot];
      } else {
        const matchedProfile = hostProfiles.find((p) => p.id === selectedValue);
        prev.profiles[slot] = matchedProfile
          ? { id: matchedProfile.id, name: matchedProfile.name }
          : { id: "", name: "" };
      }
      return prev;
    });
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
    const parsedFilePatterns = filePatternsInputText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedPromptPatterns = promptPatternsInputText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedPriority = Number.parseInt(priorityInputText.trim(), 10);

    if (
      draft.delivery.mode === "on-demand" &&
      parsedFilePatterns.length === 0 &&
      parsedPromptPatterns.length === 0
    ) {
      setEditorError(t("validationOnDemandTriggersError"));
      return;
    }

    const candidate: PolicyRule = {
      ...draft,
      id: trimmedId,
      name: trimmedName,
      description: draft.description.trim(),
      priority: Number.isFinite(parsedPriority)
        ? Math.max(-1000, Math.min(10000, parsedPriority))
        : 100,
      delivery: {
        mode: draft.delivery.mode,
        filePatterns: parsedFilePatterns,
        promptPatterns: parsedPromptPatterns,
      },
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

    const ok = await persistSharedSettings({ ...values, policies: nextPolicies });
    if (!ok) return;

    // Also persist any local variable / workspace overrides edited in the modal.
    const cleanedLocalVars: Record<string, string> = {};
    for (const [k, v] of Object.entries(localVarsDraft)) {
      if (v.trim().length > 0) {
        cleanedLocalVars[k] = v;
      }
    }
    const existingRuleLocal =
      (editingOriginalId ? localOverrides.policies[editingOriginalId] : undefined) ?? {
        profiles: {},
        vars: {},
      };
    const nextLocalPolicies = { ...localOverrides.policies };
    if (editingOriginalId && editingOriginalId !== trimmedId) {
      delete nextLocalPolicies[editingOriginalId];
    }
    nextLocalPolicies[trimmedId] = {
      ...(existingRuleLocal.enabled !== undefined ? { enabled: existingRuleLocal.enabled } : {}),
      profiles: { ...existingRuleLocal.profiles },
      vars: cleanedLocalVars,
      ...(localWorkspacesEnabled
        ? {
            workspacePatterns: localWorkspacesText
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean),
          }
        : {}),
    };
    await saveLocalMutation.mutateAsync({
      ...localOverrides,
      policies: nextLocalPolicies,
    });

    setEditorOpen(false);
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

  const buildSharedProfileSelectOptions = (ref: PolicyProfileRef | undefined) => {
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

  const buildLocalProfileSelectOptions = (
    sharedRef: PolicyProfileRef | undefined,
    localRef: PolicyProfileRef | undefined,
    hasLocalSlot: boolean,
  ) => {
    const sharedSummary =
      sharedRef?.name?.trim() || sharedRef?.id?.trim() || t("sharedUnboundShort");
    const options: { label: string; value: string }[] = [
      {
        label: t("followSharedProfileOption", { summary: sharedSummary }),
        value: INHERIT_SENTINEL,
      },
      {
        label: t("profileUnboundOption"),
        value: "",
      },
    ];

    let currentValue = INHERIT_SENTINEL;
    if (hasLocalSlot) {
      const resolved = resolveDropdownProfileValue(localRef, hostProfiles);
      currentValue = resolved.currentValue;
      if (resolved.missingLabel) {
        options.push({
          label: t("profileMissingTag", { name: resolved.missingLabel }),
          value: resolved.currentValue,
        });
      }
    }

    for (const p of hostProfiles) {
      const spec = p.model ? `${p.provider}/${p.model}` : p.provider;
      options.push({
        label: `${p.name} (${spec})`,
        value: p.id,
      });
    }
    return { currentValue, options };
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
      {/* 1. Global Switch, Host Overrides & Language */}
      <SettingsSection title={t("sectionGeneral")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("masterEnabledLabel")}
            hint={t("masterEnabledHint")}
            value={values.enabled}
            disabled={busy}
            onValueChange={(enabled) => void persistSharedSettings({ ...values, enabled }, true)}
          />
          <SettingsSelect
            label={t("hostMasterOverrideLabel", { host: hostDisplayName })}
            hint={t("hostMasterOverrideHint", { path: localFilePath })}
            value={encodeTriBool(localOverrides.enabled)}
            disabled={busy}
            options={[
              {
                label: values.enabled ? t("inheritSharedOn") : t("inheritSharedOff"),
                value: "inherit",
              },
              { label: t("localForceOn", { host: hostDisplayName }), value: "true" },
              { label: t("localForceOff", { host: hostDisplayName }), value: "false" },
            ]}
            onValueChange={(raw) => {
              const decoded = decodeTriBool(raw);
              const next: LocalHostOverrides = {
                version: 1,
                ...(decoded !== undefined ? { enabled: decoded } : {}),
                policies: localOverrides.policies,
              };
              saveLocalMutation.mutate(next, {
                onSuccess: () =>
                  toast.show(t("savedLocalToast", { host: hostDisplayName }), {
                    variant: "success",
                  }),
              });
            }}
          />
          <SettingsSelect
            label={t("languageLabel")}
            hint={t("languageHint")}
            value={values.language}
            disabled={busy}
            options={[
              { label: t("languageAuto"), value: "auto" },
              { label: t("languageEn"), value: "en" },
              { label: t("languageZh"), value: "zh-CN" },
            ]}
            onValueChange={(language) => void persistSharedSettings({ ...values, language }, true)}
          />

          {agyHookStatus ? (
            <View
              style={{
                paddingHorizontal: 16,
                paddingVertical: 12,
                borderTopWidth: 1,
                borderTopColor: colors.border,
                gap: 8,
              }}
            >
              <View
                style={{
                  flexDirection: layout.compact ? "column" : "row",
                  justifyContent: "space-between",
                  alignItems: layout.compact ? "flex-start" : "center",
                  gap: 8,
                }}
              >
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>
                    {t("agyHookRowLabel", { host: hostDisplayName })}
                  </Text>
                  <Text
                    style={{
                      color: agyHookStatus.ready
                        ? colors.statusSuccess
                        : agyHookStatus.installed
                          ? colors.statusWarning
                          : colors.foregroundMuted,
                      fontSize: 11,
                      lineHeight: 16,
                    }}
                  >
                    {agyHookStatus.installed
                      ? agyHookStatus.enabledInAgyConfig
                        ? t("agyHookStatusInstalled", {
                            version: agyHookStatus.version ?? "0.4.0",
                            path: agyHookStatus.pluginDir,
                          })
                        : t("agyHookStatusDisabledInAgy", {
                            version: agyHookStatus.version ?? "0.4.0",
                            path: agyHookStatus.pluginDir,
                          })
                      : t("agyHookStatusNotInstalled", {
                          reason: !agyHookStatus.autoInstallEffective
                            ? t("agyHookReasonOptedOut")
                            : !agyHookStatus.geminiConfigExists
                              ? t("agyHookReasonNoGeminiDir")
                              : t("agyHookReasonPending"),
                          path: agyHookStatus.pluginDir,
                        })}
                  </Text>
                </View>

                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => syncAgyHookMutation.mutate("install")}
                    style={{
                      paddingHorizontal: 11,
                      paddingVertical: 6,
                      borderRadius: 6,
                      backgroundColor: colors.surface2,
                      borderWidth: 1,
                      borderColor: colors.border,
                    }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "500" }}>
                      {t("agyHookInstallBtn")}
                    </Text>
                  </Pressable>

                  {agyHookStatus.installed ? (
                    <Pressable
                      accessibilityRole="button"
                      disabled={busy}
                      onPress={() => syncAgyHookMutation.mutate("remove")}
                      style={{
                        paddingHorizontal: 11,
                        paddingVertical: 6,
                        borderRadius: 6,
                        backgroundColor: colors.surface2,
                        borderWidth: 1,
                        borderColor: colors.border,
                      }}
                    >
                      <Text style={{ color: colors.statusDanger, fontSize: 12 }}>
                        {t("agyHookRemoveBtn")}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            </View>
          ) : null}

          {missingDependencies.length > 0 ? (
            <View
              style={{
                paddingHorizontal: 16,
                paddingVertical: 12,
                borderTopWidth: 1,
                borderTopColor: colors.border,
                gap: 4,
              }}
            >
              <Text style={{ color: colors.statusWarning, fontSize: 13, fontWeight: "600" }}>
                {t("missingDepsBannerTitle", { count: missingDependencies.length })}
              </Text>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                {t("missingDepsBannerHint", {
                  host: hostDisplayName,
                  items: missingDependencies.map((d) => `${d.name} (${d.expectedPath})`).join(", "),
                })}
              </Text>
            </View>
          ) : null}

          {hasAnyLocal || onOpenFullScreen ? (
            <View
              style={{
                paddingHorizontal: 16,
                paddingVertical: 10,
                borderTopWidth: 1,
                borderTopColor: colors.border,
                flexDirection: "row",
                justifyContent: "flex-end",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              {onOpenFullScreen ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={onOpenFullScreen}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: 6,
                    backgroundColor: colors.surface2,
                    borderWidth: 1,
                    borderColor: colors.border,
                  }}
                >
                  <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "500" }}>
                    {t("openFullStudioBtn")}
                  </Text>
                </Pressable>
              ) : null}

              {hasAnyLocal ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => {
                    saveLocalMutation.mutate(EMPTY_LOCAL_HOST_OVERRIDES, {
                      onSuccess: () =>
                        toast.show(t("clearedLocalToast", { host: hostDisplayName }), {
                          variant: "info",
                        }),
                    });
                  }}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: 6,
                    backgroundColor: colors.surface2,
                    borderWidth: 1,
                    borderColor: colors.border,
                  }}
                >
                  <Text style={{ color: colors.statusWarning, fontSize: 12, fontWeight: "500" }}>
                    {t("clearAllLocalBtn", { host: hostDisplayName })}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </SettingsCard>
      </SettingsSection>

      {/* 2. Behavioral Policies List */}
      <SettingsSection title={t("sectionPolicies", { count: values.policies.length })}>
        <View style={{ gap: 12 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
            {t("sectionPoliciesHint", { host: hostDisplayName })}
          </Text>

          {/* Preset action bar */}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => handleAddFromPreset("monitor-delegation")}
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
              disabled={busy}
              onPress={() => handleAddFromPreset("routine-chores")}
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
                {t("addPresetChores")}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => handleAddFromPreset("independent-review")}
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
                {t("addPresetReview")}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => handleAddFromPreset("pstack-routing")}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 8,
                backgroundColor: colors.surface2,
                borderWidth: 1,
                borderColor: colors.accent,
              }}
            >
              <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>
                {t("addPresetPstack")}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => handleAddFromPreset("custom-guardrail")}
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
              disabled={busy}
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
              const localPatch = localOverrides.policies[rule.id];
              const isLocallyOverridden = hasRuleLocalOverride(localOverrides, rule.id);
              const effectiveRule =
                effectiveSettings.policies.find((p) => p.id === rule.id) ?? rule;
              const effectiveActive = effectiveSettings.enabled && effectiveRule.enabled;

              const extracted = extractTemplateSlots(rule.template);
              const cardProfileSlots = [
                ...new Set([
                  ...Object.keys(rule.bindings.profiles),
                  ...Object.keys(localPatch?.profiles ?? {}),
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
                    label={t("ruleSharedEnabledLabel", { name: rule.name })}
                    hint={rule.description || rule.id}
                    value={rule.enabled}
                    disabled={busy}
                    onValueChange={(enabled) => handleToggleSharedRuleEnabled(rule.id, enabled)}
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
                      <Text
                        style={{
                          color: effectiveActive ? colors.statusSuccess : colors.foregroundMuted,
                          fontSize: 11,
                          fontWeight: "600",
                        }}
                      >
                        {effectiveActive ? t("badgeEffectiveOn") : t("badgeEffectiveOff")}
                      </Text>
                    </View>
                    <View
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 6,
                        backgroundColor: colors.surface2,
                        borderWidth: rule.delivery.mode === "on-demand" ? 1 : 0,
                        borderColor: colors.accent,
                      }}
                    >
                      <Text
                        style={{
                          color:
                            rule.delivery.mode === "on-demand"
                              ? colors.accent
                              : colors.foregroundMuted,
                          fontSize: 11,
                          fontWeight: rule.delivery.mode === "on-demand" ? "600" : "400",
                        }}
                      >
                        {rule.delivery.mode === "on-demand"
                          ? t("badgeDeliveryOnDemand")
                          : t("badgeDeliveryAlways")}
                      </Text>
                    </View>
                    {isLocallyOverridden ? (
                      <View
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: 6,
                          backgroundColor: colors.surface2,
                          borderWidth: 1,
                          borderColor: colors.statusWarning,
                        }}
                      >
                        <Text style={{ color: colors.statusWarning, fontSize: 11, fontWeight: "600" }}>
                          {t("badgeLocalOverride", { host: hostDisplayName })}
                        </Text>
                      </View>
                    ) : null}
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

                  {/* Per-rule This Host Switch Override */}
                  <SettingsSelect
                    label={t("ruleLocalEnabledLabel", { host: hostDisplayName })}
                    value={encodeTriBool(localPatch?.enabled)}
                    disabled={busy}
                    options={[
                      {
                        label: rule.enabled ? t("inheritSharedOn") : t("inheritSharedOff"),
                        value: "inherit",
                      },
                      { label: t("localForceOn", { host: hostDisplayName }), value: "true" },
                      { label: t("localForceOff", { host: hostDisplayName }), value: "false" },
                    ]}
                    onValueChange={(raw) => {
                      const decoded = decodeTriBool(raw);
                      updateLocalRulePatch(rule.id, (prev) => {
                        if (decoded === undefined) {
                          delete prev.enabled;
                        } else {
                          prev.enabled = decoded;
                        }
                        return prev;
                      });
                    }}
                  />

                  {/* Shared & This-Host Profile selectors for each profile slot */}
                  {cardProfileSlots.map((slot) => {
                    const sharedSelect = buildSharedProfileSelectOptions(
                      rule.bindings.profiles[slot],
                    );
                    const hasLocalSlot = Boolean(localPatch && slot in localPatch.profiles);
                    const localSelect = buildLocalProfileSelectOptions(
                      rule.bindings.profiles[slot],
                      localPatch?.profiles[slot],
                      hasLocalSlot,
                    );
                    return (
                      <View key={slot}>
                        <SettingsSelect
                          label={t("sharedProfileSlotLabel", { slot })}
                          value={sharedSelect.currentValue}
                          disabled={busy}
                          options={sharedSelect.options}
                          onValueChange={(val) => handleSharedProfileChange(rule.id, slot, val)}
                        />
                        <SettingsSelect
                          label={t("localProfileSlotLabel", { slot, host: hostDisplayName })}
                          value={localSelect.currentValue}
                          disabled={busy}
                          options={localSelect.options}
                          onValueChange={(val) => handleLocalProfileChange(rule.id, slot, val)}
                        />
                      </View>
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
                      flexWrap: "wrap",
                      gap: 10,
                    }}
                  >
                    {isLocallyOverridden ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() => updateLocalRulePatch(rule.id, () => null)}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 6,
                          borderRadius: 6,
                          backgroundColor: colors.surface2,
                        }}
                      >
                        <Text style={{ color: colors.statusWarning, fontSize: 12 }}>
                          {t("btnClearRuleLocal")}
                        </Text>
                      </Pressable>
                    ) : null}
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => openEditorForRule(rule, false, localOverrides)}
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

          <SettingsSwitch
            label={t("previewIgnoreLocalLabel")}
            value={previewIgnoreLocal}
            onValueChange={setPreviewIgnoreLocal}
          />

          <View style={{ padding: 16, gap: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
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
                  : (previewQuery.data?.onDemandCount ?? 0) > 0
                    ? t("previewZeroStartupWithOnDemand")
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

            {previewQuery.data?.onDemandPrompt ? (
              <View style={{ gap: 8, paddingTop: 4 }}>
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                  }}
                >
                  <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "500" }}>
                    {t("previewOnDemandSummary", {
                      count: previewQuery.data.onDemandCount,
                    })}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      void copyText(previewQuery.data?.onDemandPrompt ?? "")
                        .then(() => toast.show(t("copiedToast"), { variant: "success" }))
                        .catch(() => toast.error(t("copyFailedToast")));
                    }}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 5,
                      borderRadius: 6,
                      backgroundColor: colors.surface2,
                      borderWidth: 1,
                      borderColor: colors.accent,
                    }}
                  >
                    <Text style={{ color: colors.accent, fontSize: 11, fontWeight: "600" }}>
                      {t("previewCopyOnDemandBtn")}
                    </Text>
                  </Pressable>
                </View>

                <View
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    backgroundColor: colors.surface1,
                    borderWidth: 1,
                    borderColor: colors.accent,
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
                    {previewQuery.data.onDemandPrompt}
                  </Text>
                </View>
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
                <SettingsSelect
                  label={t("ruleDeliveryModeLabel")}
                  value={draft.delivery.mode}
                  options={[
                    { label: t("deliveryModeAlwaysOption"), value: "always" },
                    { label: t("deliveryModeOnDemandOption"), value: "on-demand" },
                  ]}
                  onValueChange={(rawMode) => {
                    const mode = rawMode as PolicyDeliveryMode;
                    setDraft({
                      ...draft,
                      delivery: { ...draft.delivery, mode },
                    });
                    if (
                      mode === "on-demand" &&
                      !filePatternsInputText.trim() &&
                      !promptPatternsInputText.trim()
                    ) {
                      setFilePatternsInputText(DEFAULT_PSTACK_FILE_PATTERNS.join("\n"));
                      setPromptPatternsInputText(DEFAULT_PSTACK_PROMPT_PATTERNS.join("\n"));
                    }
                  }}
                />
              </SettingsCard>

              {draft.delivery.mode === "on-demand" ? (
                <View
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    backgroundColor: colors.surface1,
                    borderWidth: 1,
                    borderColor: colors.accent,
                    gap: 10,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 8,
                    }}
                  >
                    <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "700" }}>
                      {t("badgeDeliveryOnDemand")}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        setFilePatternsInputText(DEFAULT_PSTACK_FILE_PATTERNS.join("\n"));
                        setPromptPatternsInputText(DEFAULT_PSTACK_PROMPT_PATTERNS.join("\n"));
                      }}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: 6,
                        backgroundColor: colors.surface2,
                        borderWidth: 1,
                        borderColor: colors.border,
                      }}
                    >
                      <Text style={{ color: colors.foreground, fontSize: 11, fontWeight: "500" }}>
                        {t("fillPstackTriggersBtn")}
                      </Text>
                    </Pressable>
                  </View>

                  <View style={{ gap: 4 }}>
                    <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                      {t("fieldFilePatterns")}
                    </Text>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                      {t("fieldFilePatternsHint")}
                    </Text>
                    <TextInput
                      value={filePatternsInputText}
                      onChangeText={setFilePatternsInputText}
                      multiline
                      autoCapitalize="none"
                      placeholder={DEFAULT_PSTACK_FILE_PATTERNS.join("\n")}
                      placeholderTextColor={colors.foregroundMuted}
                      style={{
                        minHeight: 72,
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

                  <View style={{ gap: 4 }}>
                    <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                      {t("fieldPromptPatterns")}
                    </Text>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                      {t("fieldPromptPatternsHint")}
                    </Text>
                    <TextInput
                      value={promptPatternsInputText}
                      onChangeText={setPromptPatternsInputText}
                      multiline
                      autoCapitalize="none"
                      placeholder={DEFAULT_PSTACK_PROMPT_PATTERNS.join("\n")}
                      placeholderTextColor={colors.foregroundMuted}
                      style={{
                        minHeight: 64,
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
                </View>
              ) : null}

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

              {/* Shared Workspace filters */}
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

              {/* Dynamic Shared Profile Bindings */}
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
                      const { currentValue, options } = buildSharedProfileSelectOptions(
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

              {/* Dynamic Shared Variables */}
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

              {/* Host-Local Variable & Workspace Overrides (Unsynced) */}
              <View
                style={{
                  padding: 12,
                  borderRadius: 10,
                  backgroundColor: colors.surface1,
                  borderWidth: 1,
                  borderColor: colors.statusWarning,
                  gap: 10,
                }}
              >
                <Text style={{ color: colors.statusWarning, fontSize: 12, fontWeight: "700" }}>
                  {t("sectionLocalModal", { host: hostDisplayName })}
                </Text>
                <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                  {t("sectionLocalModalHint", {
                    path: localFilePath,
                    host: hostDisplayName,
                  })}
                </Text>

                {draftDetectedSlots.varKeys.map((varKey) => (
                  <View key={`local-${varKey}`} style={{ gap: 4 }}>
                    <Text style={{ color: colors.foreground, fontSize: 11, fontWeight: "600" }}>
                      {t("localVarOverrideLabel", { key: varKey })}
                    </Text>
                    <TextInput
                      value={localVarsDraft[varKey] ?? ""}
                      onChangeText={(val) =>
                        setLocalVarsDraft({
                          ...localVarsDraft,
                          [varKey]: val,
                        })
                      }
                      multiline
                      placeholder={draft.bindings.vars[varKey] ?? ""}
                      placeholderTextColor={colors.foregroundMuted}
                      style={{
                        minHeight: 60,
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

                <SettingsCard>
                  <SettingsSwitch
                    label={t("localWorkspaceOverrideToggle", { host: hostDisplayName })}
                    hint={t("localWorkspaceOverrideHint")}
                    value={localWorkspacesEnabled}
                    onValueChange={setLocalWorkspacesEnabled}
                  />
                </SettingsCard>

                {localWorkspacesEnabled ? (
                  <TextInput
                    value={localWorkspacesText}
                    onChangeText={setLocalWorkspacesText}
                    multiline
                    autoCapitalize="none"
                    placeholder={"/home/hansong/projects/*\n!*/tmp/*"}
                    placeholderTextColor={colors.foregroundMuted}
                    style={{
                      minHeight: 56,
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
                ) : null}
              </View>

              {/* Shared Prompt Template */}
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
                  disabled={busy}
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

export function createAgentPoliciesSettingsScreen(
  openScreen?: (input: { screenId: string }) => void,
) {
  return function AgentPoliciesSettingsScreen({ theme, layout, host }: PluginSurfaceProps) {
    return (
      <PolicyStudioInner
        theme={theme}
        layout={layout}
        hostId={host.id}
        hostLabel={host.label}
        onOpenFullScreen={
          openScreen ? () => openScreen({ screenId: "policies" }) : undefined
        }
      />
    );
  };
}

export const AgentPoliciesSettingsScreen = createAgentPoliciesSettingsScreen();

export function AgentPoliciesStudioScreen({ theme, layout, host, params }: PluginScreenProps) {
  return (
    <PolicyStudioInner
      theme={theme}
      layout={layout}
      hostId={host.id}
      hostLabel={host.label}
      initialProvider={params.provider}
      initialCwd={params.cwd}
    />
  );
}

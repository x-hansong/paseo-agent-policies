import {
  POLICY_OVERRIDES_METADATA_KEY,
  POLICY_RUNTIME_STATE_METADATA_KEY,
  type SessionPolicyOverride,
  type SessionPolicyOverridesMap,
  type SessionPolicyRuntimeState,
  sessionPolicyRuntimeStateSchema,
} from "../shared/contracts.ts";
import type {
  AgentPoliciesSettings,
  LocalHostOverrides,
  PolicyRule,
} from "../shared/settings.ts";

export function mergeClientEffectiveSettings(
  shared: AgentPoliciesSettings,
  local: LocalHostOverrides | undefined | null,
): AgentPoliciesSettings {
  if (!local) return shared;
  const localPolicies = local.policies ?? {};
  if (local.enabled === undefined && Object.keys(localPolicies).length === 0) {
    return shared;
  }

  return {
    ...shared,
    enabled: local.enabled !== undefined ? local.enabled : shared.enabled,
    policies: shared.policies.map((rule) => {
      const patch = localPolicies[rule.id];
      if (!patch) return rule;
      return {
        ...rule,
        enabled: patch.enabled !== undefined ? patch.enabled : rule.enabled,
        scope: {
          ...rule.scope,
          workspacePatterns:
            patch.workspacePatterns !== undefined
              ? [...patch.workspacePatterns]
              : rule.scope.workspacePatterns,
        },
        bindings: {
          profiles: {
            ...rule.bindings.profiles,
            ...patch.profiles,
          },
          vars: {
            ...rule.bindings.vars,
            ...patch.vars,
          },
        },
      };
    }),
  };
}

export function hasRuleLocalOverride(
  local: LocalHostOverrides | undefined | null,
  policyId: string,
): boolean {
  const patch = local?.policies?.[policyId];
  if (!patch) return false;
  return (
    patch.enabled !== undefined ||
    Object.keys(patch.profiles ?? {}).length > 0 ||
    Object.keys(patch.vars ?? {}).length > 0 ||
    patch.workspacePatterns !== undefined
  );
}

export function readRuntimeStateFromMetadata(
  metadata: Readonly<Record<string, unknown>> | undefined,
): SessionPolicyRuntimeState | null {
  if (!metadata) return null;
  const raw = metadata[POLICY_RUNTIME_STATE_METADATA_KEY];
  const parsed = sessionPolicyRuntimeStateSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function resolveRunningRuleDelivery(
  effectiveRule: PolicyRule,
  runtimeState: SessionPolicyRuntimeState | null,
  override: SessionPolicyOverride | undefined,
  currentProvider: string | null,
  effectiveMasterEnabled: boolean,
  agyHookReady: boolean,
): {
  effectiveOn: boolean;
  effectiveDelivery: "always" | "on-demand" | null;
} {
  if (runtimeState) {
    if (runtimeState.alwaysIds.includes(effectiveRule.id)) {
      return { effectiveOn: true, effectiveDelivery: "always" };
    }
    if (agyHookReady && runtimeState.onDemandIds.includes(effectiveRule.id)) {
      return { effectiveOn: true, effectiveDelivery: "on-demand" };
    }
    return { effectiveOn: false, effectiveDelivery: null };
  }

  // Fallback when server runtime metadata is absent (older session opened before upgrade):
  // do not report workspace-filtered or uninstalled-hook rules as active without server confirmation.
  if (effectiveRule.scope.workspacePatterns.length > 0 && override !== "enable") {
    return { effectiveOn: false, effectiveDelivery: null };
  }
  const predicted = isRuleEffectiveForComposer(
    effectiveRule,
    override,
    currentProvider,
    effectiveMasterEnabled,
    agyHookReady,
  );
  return {
    effectiveOn: predicted.effectiveOn,
    effectiveDelivery: predicted.effectiveDelivery ?? null,
  };
}

export function readOverridesFromMetadata(
  metadata: Readonly<Record<string, unknown>> | undefined,
): SessionPolicyOverridesMap {
  if (!metadata) return {};
  const raw = metadata[POLICY_OVERRIDES_METADATA_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: SessionPolicyOverridesMap = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === "enable" || value === "disable") {
      out[key] = value;
    }
  }
  return out;
}

function escapeRegexClient(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchProviderWildcardClient(candidate: string, target: string): boolean {
  if (!candidate.includes("*")) return false;
  const regexBody = candidate
    .split("*")
    .map((segment) => escapeRegexClient(segment))
    .join(".*");
  return new RegExp(`^${regexBody}$`, "i").test(target);
}

export function matchesProviderClientSide(
  allowedProviders: readonly string[],
  provider: string | null,
): boolean {
  if (allowedProviders.length === 0) return true;
  if (allowedProviders.some((p) => p.trim() === "*")) return true;
  if (!provider) return false;
  const actual = provider.trim().toLowerCase();
  const actualBase = actual.split("/")[0] ?? actual;
  return allowedProviders.some((raw) => {
    const cand = raw.trim().toLowerCase();
    if (!cand) return false;
    if (cand.includes("*")) {
      return (
        matchProviderWildcardClient(cand, actual) ||
        (!cand.includes("/") && matchProviderWildcardClient(cand, actualBase))
      );
    }
    const candBase = cand.split("/")[0] ?? cand;
    return cand === actual || cand === actualBase || (!cand.includes("/") && candBase === actualBase);
  });
}

export function isAntigravityProviderClientSide(provider: string | null): boolean {
  if (!provider) return false;
  return (provider.trim().toLowerCase().split("/")[0] ?? "").includes("antigravity");
}

function computeAutoDelivery(
  effectiveRule: PolicyRule,
  currentProvider: string | null,
  effectiveMasterEnabled: boolean,
  agyHookAvailable = true,
): "always" | "on-demand" | null {
  const scopeMatches =
    effectiveMasterEnabled &&
    effectiveRule.enabled &&
    effectiveRule.scope.agentRole !== "subagents-only" &&
    matchesProviderClientSide(effectiveRule.scope.providers, currentProvider);
  if (!scopeMatches) return null;

  if (effectiveRule.delivery.mode === "on-demand") {
    if (!agyHookAvailable) return null;
    const hasTriggers =
      effectiveRule.delivery.filePatterns.length > 0 ||
      effectiveRule.delivery.promptPatterns.length > 0;
    return isAntigravityProviderClientSide(currentProvider) && hasTriggers ? "on-demand" : null;
  }

  return "always";
}

export function isRuleEffectiveForComposer(
  effectiveRule: PolicyRule,
  override: SessionPolicyOverride | undefined,
  currentProvider: string | null,
  effectiveMasterEnabled: boolean,
  agyHookAvailable = true,
): {
  autoOn: boolean;
  effectiveOn: boolean;
  autoDelivery?: "always" | "on-demand" | null;
  effectiveDelivery?: "always" | "on-demand" | null;
} {
  const autoDelivery = computeAutoDelivery(
    effectiveRule,
    currentProvider,
    effectiveMasterEnabled,
    agyHookAvailable,
  );
  const autoOn = autoDelivery !== null;
  const effectiveDelivery =
    override === "enable" ? "always" : override === "disable" ? null : autoDelivery;
  const effectiveOn = effectiveDelivery !== null;
  return { autoOn, effectiveOn, autoDelivery, effectiveDelivery };
}

export function cycleDraftOverride(
  effectiveRule: PolicyRule,
  currentOverride: SessionPolicyOverride | undefined,
  currentProvider: string | null,
  effectiveMasterEnabled: boolean,
  agyHookAvailable = true,
): SessionPolicyOverride | null {
  const autoDelivery = computeAutoDelivery(
    effectiveRule,
    currentProvider,
    effectiveMasterEnabled,
    agyHookAvailable,
  );
  const autoMatches = autoDelivery !== null;

  if (autoDelivery === "on-demand") {
    if (!currentOverride) return "enable";
    if (currentOverride === "enable") return "disable";
    return null;
  }

  if (!currentOverride) {
    return autoMatches ? "disable" : "enable";
  }
  if (currentOverride === "enable") {
    return autoMatches ? "disable" : null;
  }
  return null;
}

export function extractTemplateSlots(template: string): {
  profileSlots: string[];
  varKeys: string[];
} {
  const profileSet = new Set<string>();
  const varSet = new Set<string>();
  const regex = /\{\{\s*(profile|var)\s*:\s*([a-zA-Z0-9_.-]+)(?:\s*\|[\s\S]*?)?\s*\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(template)) !== null) {
    const kind = match[1];
    const key = match[2];
    if (kind === "profile" && key) profileSet.add(key);
    if (kind === "var" && key) varSet.add(key);
  }
  return {
    profileSlots: [...profileSet],
    varKeys: [...varSet],
  };
}

export function summarizeScopeLabel(rule: PolicyRule, allProvidersLabel: string): string {
  const prov =
    rule.scope.providers.length === 0 || rule.scope.providers.includes("*")
      ? allProvidersLabel
      : rule.scope.providers.join(", ");
  if (rule.scope.workspacePatterns.length > 0) {
    return `${prov} [${rule.scope.workspacePatterns.join(", ")}]`;
  }
  return prov;
}

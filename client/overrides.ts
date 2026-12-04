import {
  POLICY_OVERRIDES_METADATA_KEY,
  type SessionPolicyOverride,
  type SessionPolicyOverridesMap,
} from "../shared/contracts.ts";
import type { PolicyRule } from "../shared/settings.ts";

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
    const candBase = cand.split("/")[0] ?? cand;
    return cand === actual || cand === actualBase || (!cand.includes("/") && candBase === actualBase);
  });
}

export function cycleDraftOverride(
  rule: PolicyRule,
  currentOverride: SessionPolicyOverride | undefined,
  currentProvider: string | null,
  masterEnabled: boolean,
): SessionPolicyOverride | null {
  const autoMatches =
    masterEnabled &&
    rule.enabled &&
    rule.scope.agentRole !== "subagents-only" &&
    matchesProviderClientSide(rule.scope.providers, currentProvider);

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
  return prov;
}

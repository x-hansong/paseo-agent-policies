import os from "node:os";
import type { PluginAttachmentItem } from "@getpaseo/plugin";
import {
  PARENT_AGENT_ID_LABEL,
  POLICY_OVERRIDES_METADATA_KEY,
  type PolicyEvaluationItem,
  type SessionPolicyOverridesMap,
  sessionPolicyOverridesMapSchema,
} from "../shared/contracts.ts";
import type {
  AgentPoliciesSettings,
  LocalHostOverrides,
  PolicyProfileRef,
  PolicyRule,
} from "../shared/settings.ts";

export interface HostAgentProfile {
  id: string;
  name: string;
  provider: string;
  model?: string | null;
  modeId?: string | null;
  thinkingOptionId?: string | null;
  featureValues?: Record<string, unknown> | null;
  options?: Record<string, unknown> | null;
  systemPrompt?: string | null;
  notes?: string | null;
}

export interface PolicyEvaluationContext {
  agentId: string;
  workspaceId: string | null;
  provider: string;
  cwd: string;
  isSubagent: boolean;
  overrides?: SessionPolicyOverridesMap;
}

export interface ResolvedProfileSlot {
  status: "resolved" | "unbound" | "missing";
  matchedName: string | null;
  providerSpec: string | null;
  renderedText: string;
}

export function mergeSettingsWithLocalOverrides(
  shared: AgentPoliciesSettings,
  local: LocalHostOverrides | undefined | null,
): AgentPoliciesSettings {
  if (!local) return shared;

  const hasMasterOverride = local.enabled !== undefined;
  const localPolicies = local.policies ?? {};
  if (!hasMasterOverride && Object.keys(localPolicies).length === 0) {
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

export function isDelegatedSubagent(
  labels: Readonly<Record<string, string>> | undefined | null,
): boolean {
  const parentId = labels?.[PARENT_AGENT_ID_LABEL];
  return typeof parentId === "string" && parentId.trim().length > 0;
}

export function parseSessionOverrides(
  metadata: Readonly<Record<string, unknown>> | undefined | null,
): SessionPolicyOverridesMap {
  if (!metadata || typeof metadata !== "object") return {};
  const raw = metadata[POLICY_OVERRIDES_METADATA_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};

  const full = sessionPolicyOverridesMapSchema.safeParse(raw);
  if (full.success) return full.data;

  // Recover valid keys individually so one stale entry never drops other overrides.
  const cleaned: SessionPolicyOverridesMap = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (key.length > 0 && key.length <= 80 && (val === "enable" || val === "disable")) {
      cleaned[key] = val;
    }
  }
  return cleaned;
}

function matchProviderPattern(candidate: string, target: string): boolean {
  if (!candidate.includes("*")) return false;
  const regexBody = candidate
    .split("*")
    .map((segment) => escapeRegex(segment))
    .join(".*");
  return new RegExp(`^${regexBody}$`, "i").test(target);
}

export function matchesProvider(
  allowedProviders: readonly string[],
  actualProvider: string,
): boolean {
  if (allowedProviders.length === 0) return true;
  const normalizedActual = actualProvider.trim().toLowerCase();
  const actualBase = normalizedActual.split("/")[0] ?? normalizedActual;

  for (const raw of allowedProviders) {
    const candidate = raw.trim().toLowerCase();
    if (!candidate) continue;
    if (candidate === "*") return true;
    if (candidate.includes("*")) {
      if (
        matchProviderPattern(candidate, normalizedActual) ||
        (!candidate.includes("/") && matchProviderPattern(candidate, actualBase))
      ) {
        return true;
      }
      continue;
    }
    const candidateBase = candidate.split("/")[0] ?? candidate;
    if (
      candidate === normalizedActual ||
      candidate === actualBase ||
      (candidate.includes("/") === false && candidateBase === actualBase)
    ) {
      return true;
    }
  }
  return false;
}

function normalizePosixPath(input: string): string {
  const trimmed = input.trim().replaceAll("\\", "/");
  if (trimmed === "~") {
    return os.homedir().replaceAll("\\", "/");
  }
  if (trimmed.startsWith("~/")) {
    return `${os.homedir().replaceAll("\\", "/")}/${trimmed.slice(2)}`.replace(/\/{2,}/g, "/");
  }
  return trimmed.replace(/\/+$/g, "") || "/";
}

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegExp(globPattern: string): RegExp {
  let out = "";
  for (const ch of globPattern) {
    if (ch === "*") out += ".*";
    else if (ch === "?") out += ".";
    else out += escapeRegex(ch);
  }
  const anchored = globPattern.startsWith("/") || globPattern.startsWith("*");
  return new RegExp(anchored ? `^${out}$` : `(?:^|/)${out}(?:$|/)`, "i");
}

function matchesSinglePathPattern(rawPattern: string, normalizedCwd: string): boolean {
  const pat = normalizePosixPath(rawPattern);
  if (!pat || pat === "*") return true;

  if (pat.includes("*") || pat.includes("?")) {
    return globToRegExp(pat).test(normalizedCwd);
  }

  if (pat.startsWith("/")) {
    const lowerCwd = normalizedCwd.toLowerCase();
    const lowerPat = pat.toLowerCase();
    return lowerCwd === lowerPat || lowerCwd.startsWith(`${lowerPat}/`);
  }

  return normalizedCwd.toLowerCase().includes(pat.toLowerCase());
}

export function matchesWorkspacePatterns(
  patterns: readonly string[],
  cwd: string,
): boolean {
  const cleaned = patterns.map((p) => p.trim()).filter(Boolean);
  if (cleaned.length === 0) return true;

  const normalizedCwd = normalizePosixPath(cwd || "");
  const exclusions: string[] = [];
  const inclusions: string[] = [];

  for (const pat of cleaned) {
    if (pat.startsWith("!") && pat.length > 1) {
      exclusions.push(pat.slice(1).trim());
    } else {
      inclusions.push(pat);
    }
  }

  for (const excl of exclusions) {
    if (excl && matchesSinglePathPattern(excl, normalizedCwd)) {
      return false;
    }
  }

  if (inclusions.length === 0) return true;
  return inclusions.some((incl) => matchesSinglePathPattern(incl, normalizedCwd));
}

function findMatchingHostProfile(
  ref: PolicyProfileRef | undefined,
  fallbackSlotToken: string,
  profiles: readonly HostAgentProfile[],
): { status: "resolved" | "unbound" | "missing"; profile: HostAgentProfile | null; requestedLabel: string } {
  const id = ref?.id?.trim() ?? "";
  const name = ref?.name?.trim() ?? "";

  if (!id && !name) {
    // Allow direct `{{profile:Sol}}` shorthand when the slot token itself names a host profile.
    const direct = profiles.find(
      (p) =>
        p.name.toLowerCase() === fallbackSlotToken.toLowerCase() ||
        p.id.toLowerCase() === fallbackSlotToken.toLowerCase(),
    );
    if (direct) {
      return { status: "resolved", profile: direct, requestedLabel: direct.name };
    }
    return { status: "unbound", profile: null, requestedLabel: "" };
  }

  if (id) {
    const exactById = profiles.find((p) => p.id === id);
    if (exactById) {
      return { status: "resolved", profile: exactById, requestedLabel: exactById.name };
    }
  }

  if (name) {
    const lowerName = name.toLowerCase();
    const byName =
      profiles.find((p) => p.name.toLowerCase() === lowerName) ??
      profiles.find((p) => p.id.toLowerCase() === lowerName);
    if (byName) {
      return { status: "resolved", profile: byName, requestedLabel: byName.name };
    }
  }

  if (id) {
    const lowerId = id.toLowerCase();
    const byIdAsName = profiles.find((p) => p.name.toLowerCase() === lowerId);
    if (byIdAsName) {
      return { status: "resolved", profile: byIdAsName, requestedLabel: byIdAsName.name };
    }
  }

  return {
    status: "missing",
    profile: null,
    requestedLabel: name || id,
  };
}

const MAX_PROFILE_NOTES_CHARS = 400;

function formatProfileNotes(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  if (collapsed.length <= MAX_PROFILE_NOTES_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_PROFILE_NOTES_CHARS - 1)}…`;
}

export function resolveProfileSlot(
  ref: PolicyProfileRef | undefined,
  slotName: string,
  profiles: readonly HostAgentProfile[],
): ResolvedProfileSlot {
  const match = findMatchingHostProfile(ref, slotName, profiles);

  if (match.status === "unbound") {
    return {
      status: "unbound",
      matchedName: null,
      providerSpec: null,
      renderedText: [
        `- 未固定绑定特定 Profile（槽位 \`${slotName}\`）：请先调用一次 Paseo \`list_profiles\` 选择最适合该任务的轻量/执行 Profile 并按其配置展开到 \`create_agent\`（若未配置合适 Profile，则复用当前可用 Provider），保持 \`notifyOnFinish: true\`。`,
      ].join("\n"),
    };
  }

  if (match.status === "missing" || !match.profile) {
    return {
      status: "missing",
      matchedName: null,
      providerSpec: null,
      renderedText: [
        `- 原绑定 Profile「${match.requestedLabel}」在当前主机不存在：请调用一次 Paseo \`list_profiles\` 选择职责最接近的可用 Profile 展开到 \`create_agent\`（并顺带告知用户发生了回退），保持 \`notifyOnFinish: true\`。`,
      ].join("\n"),
    };
  }

  const p = match.profile;
  const providerSpec = p.model ? `${p.provider}/${p.model}` : p.provider;

  const settingsObj: Record<string, unknown> = {};
  if (p.modeId) settingsObj.modeId = p.modeId;
  if (p.thinkingOptionId) settingsObj.thinkingOptionId = p.thinkingOptionId;
  const mergedFeatures = {
    ...(p.featureValues ?? {}),
    ...(p.options ?? {}),
  };
  if (Object.keys(mergedFeatures).length > 0) {
    settingsObj.features = mergedFeatures;
  }
  if (p.systemPrompt?.trim()) {
    settingsObj.systemPrompt = p.systemPrompt.trim();
  }

  const lines = [
    `- 已绑定 Paseo Profile「${p.name}」（服务端已预解析，**直接传入以下参数调用 \`create_agent\`，无需再调 \`list_profiles\`**）：`,
    `  - \`provider\`: \`${JSON.stringify(providerSpec)}\``,
  ];
  if (Object.keys(settingsObj).length > 0) {
    lines.push(`  - \`settings\`: \`${JSON.stringify(settingsObj)}\``);
  }
  lines.push(`  - \`notifyOnFinish\`: \`true\``);
  const profileNotes = formatProfileNotes(p.notes);
  if (profileNotes) {
    lines.push(`  - 角色说明：${profileNotes}`);
  }

  return {
    status: "resolved",
    matchedName: p.name,
    providerSpec,
    renderedText: lines.join("\n"),
  };
}

export function renderPolicyTemplate(
  policy: PolicyRule,
  context: PolicyEvaluationContext,
  profiles: readonly HostAgentProfile[],
): {
  renderedBody: string;
  resolvedProfiles: Record<
    string,
    {
      status: "resolved" | "unbound" | "missing";
      matchedName: string | null;
      providerSpec: string | null;
    }
  >;
} {
  const resolvedProfiles: Record<
    string,
    {
      status: "resolved" | "unbound" | "missing";
      matchedName: string | null;
      providerSpec: string | null;
    }
  > = {};

  // Also pre-evaluate declared profile slots so diagnostics show unused or bound slots cleanly.
  for (const [slot, ref] of Object.entries(policy.bindings.profiles ?? {})) {
    const resolved = resolveProfileSlot(ref, slot, profiles);
    resolvedProfiles[slot] = {
      status: resolved.status,
      matchedName: resolved.matchedName,
      providerSpec: resolved.providerSpec,
    };
  }

  const rendered = policy.template.replace(
    /\{\{\s*(profile|var|agent)\s*:\s*([a-zA-Z0-9_.-]+)(?:\s*\|\s*([\s\S]*?))?\s*\}\}/g,
    (_fullMatch, kind: string, key: string, inlineFallback?: string) => {
      if (kind === "profile") {
        const ref = policy.bindings.profiles?.[key];
        const slotResult = resolveProfileSlot(ref, key, profiles);
        resolvedProfiles[key] = {
          status: slotResult.status,
          matchedName: slotResult.matchedName,
          providerSpec: slotResult.providerSpec,
        };
        return slotResult.renderedText;
      }

      if (kind === "var") {
        const configured = policy.bindings.vars?.[key];
        if (typeof configured === "string" && configured.trim().length > 0) {
          return configured.trim();
        }
        return inlineFallback !== undefined ? inlineFallback.trim() : "";
      }

      if (kind === "agent") {
        switch (key) {
          case "provider":
            return context.provider || "unknown";
          case "cwd":
            return context.cwd || ".";
          case "workspaceId":
            return context.workspaceId ?? "none";
          case "id":
            return context.agentId || "unknown";
          default:
            return inlineFallback !== undefined ? inlineFallback.trim() : "";
        }
      }

      return _fullMatch;
    },
  );

  return {
    renderedBody: rendered.trim(),
    resolvedProfiles,
  };
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function evaluatePolicies(
  settings: AgentPoliciesSettings,
  context: PolicyEvaluationContext,
  profiles: readonly HostAgentProfile[],
): {
  injectedPrompt: string | null;
  matchedCount: number;
  items: PolicyEvaluationItem[];
} {
  const overrides = context.overrides ?? {};
  const indexed = settings.policies.map((rule, idx) => ({ rule, idx }));
  indexed.sort((a, b) => a.rule.priority - b.rule.priority || a.idx - b.idx);

  const items: PolicyEvaluationItem[] = [];
  const activeBlocks: string[] = [];

  for (const { rule } of indexed) {
    const override = overrides[rule.id];

    if (override === "disable") {
      items.push({
        id: rule.id,
        name: rule.name,
        priority: rule.priority,
        matched: false,
        reason: "forced-off",
        renderedBody: null,
        resolvedProfiles: {},
      });
      continue;
    }

    if (override === "enable") {
      const { renderedBody, resolvedProfiles } = renderPolicyTemplate(rule, context, profiles);
      items.push({
        id: rule.id,
        name: rule.name,
        priority: rule.priority,
        matched: true,
        reason: "forced-on",
        renderedBody,
        resolvedProfiles,
      });
      activeBlocks.push(
        `<policy id="${escapeXmlAttr(rule.id)}" name="${escapeXmlAttr(rule.name)}">\n${renderedBody}\n</policy>`,
      );
      continue;
    }

    if (!settings.enabled) {
      items.push({
        id: rule.id,
        name: rule.name,
        priority: rule.priority,
        matched: false,
        reason: "master-disabled",
        renderedBody: null,
        resolvedProfiles: {},
      });
      continue;
    }

    if (!rule.enabled) {
      items.push({
        id: rule.id,
        name: rule.name,
        priority: rule.priority,
        matched: false,
        reason: "policy-disabled",
        renderedBody: null,
        resolvedProfiles: {},
      });
      continue;
    }

    if (rule.scope.agentRole === "root-only" && context.isSubagent) {
      items.push({
        id: rule.id,
        name: rule.name,
        priority: rule.priority,
        matched: false,
        reason: "role-mismatch",
        renderedBody: null,
        resolvedProfiles: {},
      });
      continue;
    }

    if (rule.scope.agentRole === "subagents-only" && !context.isSubagent) {
      items.push({
        id: rule.id,
        name: rule.name,
        priority: rule.priority,
        matched: false,
        reason: "role-mismatch",
        renderedBody: null,
        resolvedProfiles: {},
      });
      continue;
    }

    if (!matchesProvider(rule.scope.providers, context.provider)) {
      items.push({
        id: rule.id,
        name: rule.name,
        priority: rule.priority,
        matched: false,
        reason: "provider-mismatch",
        renderedBody: null,
        resolvedProfiles: {},
      });
      continue;
    }

    if (!matchesWorkspacePatterns(rule.scope.workspacePatterns, context.cwd)) {
      items.push({
        id: rule.id,
        name: rule.name,
        priority: rule.priority,
        matched: false,
        reason: "workspace-mismatch",
        renderedBody: null,
        resolvedProfiles: {},
      });
      continue;
    }

    const { renderedBody, resolvedProfiles } = renderPolicyTemplate(rule, context, profiles);
    items.push({
      id: rule.id,
      name: rule.name,
      priority: rule.priority,
      matched: true,
      reason: "matched",
      renderedBody,
      resolvedProfiles,
    });
    activeBlocks.push(
      `<policy id="${escapeXmlAttr(rule.id)}" name="${escapeXmlAttr(rule.name)}">\n${renderedBody}\n</policy>`,
    );
  }

  if (activeBlocks.length === 0) {
    return {
      injectedPrompt: null,
      matchedCount: 0,
      items,
    };
  }

  const injectedPrompt = [
    `<paseo-agent-policies count="${activeBlocks.length}">`,
    activeBlocks.join("\n\n"),
    `</paseo-agent-policies>`,
  ].join("\n");

  return {
    injectedPrompt,
    matchedCount: activeBlocks.length,
    items,
  };
}

export function formatPolicyAttachmentItem(
  policy: PolicyRule,
  context: PolicyEvaluationContext,
  profiles: readonly HostAgentProfile[],
): PluginAttachmentItem {
  const { renderedBody, resolvedProfiles } = renderPolicyTemplate(policy, context, profiles);
  const boundSummary = Object.entries(resolvedProfiles)
    .filter(([, v]) => v.matchedName)
    .map(([slot, v]) => `${slot}→${v.matchedName}`)
    .join(", ");

  const scopeBadge = policy.scope.providers.includes("*")
    ? "all providers"
    : policy.scope.providers.join(", ");

  const subtitleParts = [
    policy.description?.trim() || scopeBadge,
    boundSummary ? `[${boundSummary}]` : "",
  ].filter(Boolean);

  const subtitle = subtitleParts.join(" · ").slice(0, 200);

  const directiveText = [
    `<paseo-policy-directive id="${escapeXmlAttr(policy.id)}" name="${escapeXmlAttr(policy.name)}">`,
    `Active behavioral policy attached for this session/turn — follow its routing boundaries and constraints:`,
    ``,
    renderedBody,
    `</paseo-policy-directive>`,
  ].join("\n");

  return {
    id: policy.id,
    identifier: policy.id,
    title: policy.name,
    ...(subtitle ? { subtitle } : {}),
    url: `https://paseo.local/agent-policies/${encodeURIComponent(policy.id)}`,
    text: directiveText,
    resourceType: "agent-policy",
  };
}

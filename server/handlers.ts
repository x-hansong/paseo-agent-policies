import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type {
  PluginHandlerContext,
  PluginHookContext,
  PluginSessionOpenRequest,
  PluginSettings,
} from "@getpaseo/plugin/server";
import type {
  inspectEnvironmentRpc,
  previewPoliciesRpc,
  readLocalOverridesRpc,
  renderPolicyAttachmentRpc,
  searchPolicyAttachmentsRpc,
  writeLocalOverridesRpc,
} from "../shared/contracts.ts";
import {
  type AgentPoliciesSettings,
  DEFAULT_AGENT_POLICIES_SETTINGS,
  type agentPoliciesSettingsSchema,
} from "../shared/settings.ts";
import {
  type HostAgentProfile,
  evaluatePolicies,
  formatPolicyAttachmentItem,
  isDelegatedSubagent,
  mergeSettingsWithLocalOverrides,
  parseSessionOverrides,
} from "./engine.ts";
import { readLocalHostOverrides, writeLocalHostOverrides } from "./local-overrides.ts";

export type PoliciesSettingsHandle = PluginSettings<typeof agentPoliciesSettingsSchema>;

export async function readPoliciesSettings(
  settingsHandle: PoliciesSettingsHandle,
): Promise<AgentPoliciesSettings> {
  try {
    const state = await settingsHandle.read();
    if (state.status === "ready") {
      return state.values;
    }
    console.error("[paseo-agent-policies] settings invalid, using defaults:", state.error);
  } catch (err) {
    console.error(
      "[paseo-agent-policies] failed to read settings:",
      err instanceof Error ? err.message : String(err),
    );
  }
  return DEFAULT_AGENT_POLICIES_SETTINGS;
}

export async function readEffectiveSettings(
  settingsHandle: PoliciesSettingsHandle,
  localOverridesPath?: string,
): Promise<AgentPoliciesSettings> {
  const [shared, localSnap] = await Promise.all([
    readPoliciesSettings(settingsHandle),
    readLocalHostOverrides(localOverridesPath),
  ]);
  return mergeSettingsWithLocalOverrides(shared, localSnap.overrides);
}

export async function fetchHostProfiles(
  paseo: PluginHandlerContext["paseo"],
): Promise<HostAgentProfile[]> {
  try {
    const configRes = await paseo.config.get();
    const rawProfiles = configRes.config.agentProfiles ?? [];
    return rawProfiles.map((p) => ({
      id: p.id,
      name: p.name,
      provider: p.provider,
      model: p.model ?? null,
      modeId: p.modeId ?? null,
      thinkingOptionId: p.thinkingOptionId ?? null,
      featureValues: (p as { featureValues?: Record<string, unknown> | null }).featureValues ?? null,
      options: (p as { options?: Record<string, unknown> | null }).options ?? null,
      systemPrompt: (p as { systemPrompt?: string | null }).systemPrompt ?? null,
      notes: p.notes ?? null,
    }));
  } catch (err) {
    console.error(
      "[paseo-agent-policies] failed to read agentProfiles:",
      err instanceof Error ? err.message : String(err),
    );
    return [];
  }
}

export async function handleAgentOpenBefore(
  request: PluginSessionOpenRequest,
  context: PluginHookContext,
  settingsHandle: PoliciesSettingsHandle,
  localOverridesPath?: string,
): Promise<PluginSessionOpenRequest | undefined> {
  if (request.purpose === "history" || request.background) {
    return undefined;
  }

  const [effectiveSettings, profiles] = await Promise.all([
    readEffectiveSettings(settingsHandle, localOverridesPath),
    fetchHostProfiles(context.paseo),
  ]);

  const evaluation = evaluatePolicies(
    effectiveSettings,
    {
      agentId: request.agentId,
      workspaceId: request.workspaceId ?? null,
      provider: request.provider,
      cwd: request.cwd,
      isSubagent: isDelegatedSubagent(request.labels),
      overrides: parseSessionOverrides(request.metadata as Readonly<Record<string, unknown>>),
    },
    profiles,
  );

  if (!evaluation.injectedPrompt) {
    return undefined;
  }

  return {
    ...request,
    appendSystemPrompt: [...(request.appendSystemPrompt ?? []), evaluation.injectedPrompt],
  };
}

export async function handleInspectEnvironment(
  input: RpcInput<typeof inspectEnvironmentRpc>,
  context: PluginHandlerContext,
): Promise<RpcOutput<typeof inspectEnvironmentRpc>> {
  const { paseo } = context;
  const [profiles, providerSnap] = await Promise.all([
    fetchHostProfiles(paseo),
    paseo.providers.snapshot(input.cwd ? { cwd: input.cwd } : {}).catch(() => null),
  ]);

  const seenProviders = new Set<string>();
  const providers: RpcOutput<typeof inspectEnvironmentRpc>["providers"] = [];

  for (const entry of providerSnap?.entries ?? []) {
    if (seenProviders.has(entry.provider)) continue;
    seenProviders.add(entry.provider);
    providers.push({
      provider: entry.provider,
      label: entry.label ?? entry.provider,
      enabled: Boolean(entry.enabled),
      status: entry.status,
    });
  }

  for (const fallback of [
    { provider: "better-paseo-antigravity", label: "Better Paseo Antigravity" },
    { provider: "antigravity", label: "Antigravity" },
  ]) {
    if (!seenProviders.has(fallback.provider)) {
      seenProviders.add(fallback.provider);
      providers.push({
        provider: fallback.provider,
        label: fallback.label,
        enabled: true,
        status: "configured",
      });
    }
  }

  return {
    profiles: profiles.map((p) => ({
      id: p.id,
      name: p.name,
      provider: p.provider,
      model: p.model ?? null,
      modeId: p.modeId ?? null,
      thinkingOptionId: p.thinkingOptionId ?? null,
      notes: p.notes ?? null,
    })),
    providers,
  };
}

export async function handleReadLocalOverrides(
  _input: RpcInput<typeof readLocalOverridesRpc>,
  localOverridesPath?: string,
): Promise<RpcOutput<typeof readLocalOverridesRpc>> {
  return readLocalHostOverrides(localOverridesPath);
}

export async function handleWriteLocalOverrides(
  input: RpcInput<typeof writeLocalOverridesRpc>,
  localOverridesPath?: string,
): Promise<RpcOutput<typeof writeLocalOverridesRpc>> {
  return writeLocalHostOverrides(input.overrides, localOverridesPath);
}

export async function handlePreviewPolicies(
  input: RpcInput<typeof previewPoliciesRpc>,
  context: PluginHandlerContext,
  settingsHandle: PoliciesSettingsHandle,
  localOverridesPath?: string,
): Promise<RpcOutput<typeof previewPoliciesRpc>> {
  const [sharedSettings, localSnap, profiles] = await Promise.all([
    readPoliciesSettings(settingsHandle),
    readLocalHostOverrides(localOverridesPath),
    fetchHostProfiles(context.paseo),
  ]);

  const effective = input.ignoreLocalOverrides
    ? sharedSettings
    : mergeSettingsWithLocalOverrides(sharedSettings, localSnap.overrides);

  return evaluatePolicies(
    effective,
    {
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      provider: input.provider,
      cwd: input.cwd,
      isSubagent: input.isSubagent,
      overrides: input.overrides,
    },
    profiles,
  );
}

export async function handleSearchPolicyAttachments(
  input: RpcInput<typeof searchPolicyAttachmentsRpc>,
  context: PluginHandlerContext,
  settingsHandle: PoliciesSettingsHandle,
  localOverridesPath?: string,
): Promise<RpcOutput<typeof searchPolicyAttachmentsRpc>> {
  const [effective, profiles] = await Promise.all([
    readEffectiveSettings(settingsHandle, localOverridesPath),
    fetchHostProfiles(context.paseo),
  ]);

  const query = input.query.trim().toLowerCase();
  const terms = query ? query.split(/\s+/).filter(Boolean) : [];

  const matching = effective.policies
    .filter((policy) => {
      if (terms.length === 0) return true;
      const haystack = [
        policy.id,
        policy.name,
        policy.description,
        policy.scope.providers.join(" "),
        policy.template,
      ]
        .join("\n")
        .toLowerCase();
      return terms.every((term) => haystack.includes(term));
    })
    .sort((a, b) => {
      const aExact = a.id.toLowerCase() === query || a.name.toLowerCase() === query ? 0 : 1;
      const bExact = b.id.toLowerCase() === query || b.name.toLowerCase() === query ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.priority - b.priority;
    });

  const evalContext = {
    agentId: "attached-turn",
    workspaceId: null,
    provider: "any",
    cwd: ".",
    isSubagent: false,
  };

  return {
    items: matching.slice(0, 50).map((policy) =>
      formatPolicyAttachmentItem(policy, evalContext, profiles),
    ),
  };
}

export async function handleRenderPolicyAttachment(
  input: RpcInput<typeof renderPolicyAttachmentRpc>,
  context: PluginHandlerContext,
  settingsHandle: PoliciesSettingsHandle,
  localOverridesPath?: string,
): Promise<RpcOutput<typeof renderPolicyAttachmentRpc>> {
  const [effective, profiles] = await Promise.all([
    readEffectiveSettings(settingsHandle, localOverridesPath),
    fetchHostProfiles(context.paseo),
  ]);

  const policy = effective.policies.find(
    (p) => p.id.toLowerCase() === input.policyId.trim().toLowerCase(),
  );
  if (!policy) {
    throw new Error(`Policy not found: ${input.policyId}`);
  }

  const item = formatPolicyAttachmentItem(
    policy,
    {
      agentId: input.agentId ?? "attached-turn",
      workspaceId: input.workspaceId ?? null,
      provider: input.provider ?? "any",
      cwd: input.cwd ?? ".",
      isSubagent: false,
    },
    profiles,
  );

  return { item };
}

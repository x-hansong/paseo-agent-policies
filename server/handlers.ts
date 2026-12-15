import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type {
  PluginHandlerContext,
  PluginHookContext,
  PluginSessionOpenRequest,
  PluginSettings,
} from "@getpaseo/plugin/server";
import {
  AGY_SESSION_BUNDLE_ENV_VAR,
  POLICY_RUNTIME_STATE_METADATA_KEY,
} from "../shared/contracts.ts";
import type {
  AgyHookStatus,
  PolicyEvaluationItem,
  inspectAgyHookRpc,
  syncAgyHookRpc,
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
  type PolicyEvaluationContext,
  evaluatePolicies,
  formatPolicyAttachmentItem,
  isAntigravityProvider,
  isDelegatedSubagent,
  mergeSettingsWithLocalOverrides,
  parseSessionOverrides,
} from "./engine.ts";
import {
  type AgyHookOptions,
  ensureAgyHookInstalled,
  inspectAgyHookStatus,
  removeAgyHookInstalled,
  removeSessionOnDemandBundle,
  resolveSessionBundlePath,
  writeSessionOnDemandBundle,
} from "./agy-hook.ts";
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

function isAgyHookAvailableForHost(status: AgyHookStatus) {
  return status.enabledInAgyConfig && (status.installed || status.autoInstallEffective);
}

export interface TrackedActiveSession extends PolicyEvaluationContext {
  hookLoadedAtOpen: boolean;
  startupAlwaysIds: string[];
}

function publishRuntimeMetadata(
  paseo: PluginHandlerContext["paseo"] | undefined,
  agentId: string,
  alwaysIds: string[],
  onDemandIds: string[],
) {
  const agentsApi = (
    paseo as
      | {
          agents?: {
            ref?: (id: string) => {
              setMetadata?: (patch: Record<string, unknown>) => Promise<void>;
            };
          };
        }
      | undefined
  )?.agents;
  const setMeta = agentsApi?.ref?.(agentId)?.setMetadata;
  if (typeof setMeta !== "function") return;
  // Start without `await` so `agent.open.before` never deadlocks waiting on the opening agent.
  void setMeta({
    [POLICY_RUNTIME_STATE_METADATA_KEY]: {
      alwaysIds,
      onDemandIds,
    },
  }).catch(() => {});
}

export class ActiveSessions {
  paseo?: PluginHandlerContext["paseo"];
  contexts = new Map<string, TrackedActiveSession>();
  profiles: HostAgentProfile[] = [];

  remember(
    session: PolicyEvaluationContext,
    profiles: HostAgentProfile[],
    options: { hookLoadedAtOpen?: boolean; startupAlwaysIds?: string[] } = {},
  ): string | undefined {
    if (!isAntigravityProvider(session.provider)) return;
    this.profiles = profiles;
    this.contexts.delete(session.agentId);
    this.contexts.set(session.agentId, {
      ...session,
      hookLoadedAtOpen: options.hookLoadedAtOpen ?? true,
      startupAlwaysIds: options.startupAlwaysIds ?? [],
    });
    if (this.contexts.size > 1024) {
      const oldest = this.contexts.keys().next();
      if (!oldest.done) {
        this.contexts.delete(oldest.value);
        return oldest.value;
      }
    }
  }
}

export async function refreshActiveSessionBundles(
  sessions: ActiveSessions,
  settingsHandle: PoliciesSettingsHandle,
  localOverridesPath?: string,
  hookOptions?: AgyHookOptions,
) {
  if (!sessions.contexts.size) return;
  const [shared, { overrides }] = await Promise.all([
    readPoliciesSettings(settingsHandle),
    readLocalHostOverrides(localOverridesPath),
  ]);
  const effective = mergeSettingsWithLocalOverrides(shared, overrides);
  const status = await inspectAgyHookStatus(hookOptions, overrides.agyHookAutoInstall !== false);
  if (sessions.paseo) sessions.profiles = await fetchHostProfiles(sessions.paseo);
  await Promise.all(Array.from(sessions.contexts.values(), async session => {
    const agyHookAvailable = session.hookLoadedAtOpen && status.ready;
    const { onDemandRules } = evaluatePolicies(effective, { ...session, agyHookAvailable }, sessions.profiles);
    if (onDemandRules.length) {
      await writeSessionOnDemandBundle(session.agentId, onDemandRules, hookOptions);
    } else {
      // A later edit can re-enable the bundle while native children are still running.
      await removeSessionOnDemandBundle(session.agentId, { ...hookOptions, keepRootClaim: true });
    }
    publishRuntimeMetadata(
      sessions.paseo,
      session.agentId,
      session.startupAlwaysIds,
      onDemandRules.map((r) => r.id),
    );
  }));
}

export async function handleAgentOpenBefore(
  request: PluginSessionOpenRequest,
  context: PluginHookContext,
  settingsHandle: PoliciesSettingsHandle,
  localOverridesPath?: string,
  hookOptions?: AgyHookOptions,
  sessions?: ActiveSessions,
): Promise<PluginSessionOpenRequest | undefined> {
  if (sessions) sessions.paseo = context.paseo;
  if (request.purpose === "history" || request.background) {
    return undefined;
  }

  const [shared, localSnap, profiles] = await Promise.all([
    readPoliciesSettings(settingsHandle),
    readLocalHostOverrides(localOverridesPath),
    fetchHostProfiles(context.paseo),
  ]);
  const session = {
    agentId: request.agentId,
    workspaceId: request.workspaceId ?? null,
    provider: request.provider,
    cwd: request.cwd,
    isSubagent: isDelegatedSubagent(request.labels),
    overrides: parseSessionOverrides(request.metadata as Readonly<Record<string, unknown>>),
  };
  const effective = mergeSettingsWithLocalOverrides(shared, localSnap.overrides);
  const autoInstall = localSnap.overrides.agyHookAutoInstall !== false;
  const isAgy = isAntigravityProvider(request.provider);
  const logSetupError = (err: unknown) =>
    console.error("[paseo-agent-policies] on-demand hook setup failed:", err);
  let agyHookAvailable = false;
  let hookLoadedAtOpen = false;
  let hookSetupFailed = false;
  if (isAgy) {
    try {
      let status = await inspectAgyHookStatus(hookOptions, autoInstall);
      if (isAgyHookAvailableForHost(status) && autoInstall) {
        await ensureAgyHookInstalled(hookOptions);
        status = await inspectAgyHookStatus(hookOptions, autoInstall);
      }
      hookLoadedAtOpen = status.ready;
      agyHookAvailable = status.ready;
    } catch (err) {
      hookSetupFailed = true;
      logSetupError(err);
    }
  }
  const evaluation = evaluatePolicies(effective, { ...session, agyHookAvailable }, profiles);
  const { injectedPrompt, onDemandRules } = evaluation;
  const startupAlwaysIds = evaluation.items
    .filter((item: PolicyEvaluationItem) => item.matched && item.effectiveDelivery === "always")
    .map((item: PolicyEvaluationItem) => item.id);
  let activeOnDemandIds: string[] = [];
  let bundlePath: string | undefined;
  if (isAgy && !hookSetupFailed) {
    bundlePath = resolveSessionBundlePath(request.agentId, hookOptions);
    try {
      const evictedId = sessions?.remember(session, profiles, {
        hookLoadedAtOpen,
        startupAlwaysIds,
      });
      if (evictedId !== undefined) {
        await removeSessionOnDemandBundle(evictedId, { ...hookOptions, keepRootClaim: true });
      }
      const resetRootClaim = request.reason === "create";
      if (onDemandRules.length && hookLoadedAtOpen) {
        await writeSessionOnDemandBundle(request.agentId, onDemandRules, { ...hookOptions, resetRootClaim });
        activeOnDemandIds = onDemandRules.map((r) => r.id);
      } else {
        await removeSessionOnDemandBundle(request.agentId, { ...hookOptions, keepRootClaim: !resetRootClaim });
      }
    } catch (err) {
      logSetupError(err);
      activeOnDemandIds = [];
      bundlePath = undefined;
    }
  }
  publishRuntimeMetadata(context.paseo, request.agentId, startupAlwaysIds, activeOnDemandIds);
  if (!injectedPrompt && !bundlePath) return undefined;
  return {
    ...request,
    ...(injectedPrompt ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), injectedPrompt] } : {}),
    ...(bundlePath ? { env: { ...request.env, [AGY_SESSION_BUNDLE_ENV_VAR]: bundlePath } } : {}),
  };
}

export async function handleInspectAgyHook(
  _input: RpcInput<typeof inspectAgyHookRpc>,
  localOverridesPath?: string,
  hookOptions?: AgyHookOptions,
): Promise<RpcOutput<typeof inspectAgyHookRpc>> {
  const { overrides } = await readLocalHostOverrides(localOverridesPath);
  return inspectAgyHookStatus(hookOptions, overrides.agyHookAutoInstall !== false);
}

export async function handleSyncAgyHook(
  input: RpcInput<typeof syncAgyHookRpc>,
  localOverridesPath?: string,
  hookOptions?: AgyHookOptions,
): Promise<RpcOutput<typeof syncAgyHookRpc>> {
  const { overrides } = await readLocalHostOverrides(localOverridesPath);
  if (input.action === "install") {
    await ensureAgyHookInstalled(hookOptions);
    if (overrides.agyHookAutoInstall === false) {
      await writeLocalHostOverrides({ ...overrides, agyHookAutoInstall: undefined }, localOverridesPath);
    }
  } else {
    await writeLocalHostOverrides({ ...overrides, agyHookAutoInstall: false }, localOverridesPath);
    await removeAgyHookInstalled(hookOptions);
  }
  return handleInspectAgyHook({}, localOverridesPath, hookOptions);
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
  hookOptions?: AgyHookOptions,
  sessions?: ActiveSessions,
  settingsHandle?: PoliciesSettingsHandle,
): Promise<RpcOutput<typeof writeLocalOverridesRpc>> {
  // Older clients replace the whole document when changing the master switch.
  // Only an explicit install should undo a manual removal.
  const overrides = { ...input.overrides };
  if (overrides.agyHookAutoInstall === undefined) {
    const current = await readLocalHostOverrides(localOverridesPath);
    overrides.agyHookAutoInstall = current.overrides.agyHookAutoInstall;
  }
  const saved = await writeLocalHostOverrides(overrides, localOverridesPath);
  if (sessions && settingsHandle) {
    await refreshActiveSessionBundles(sessions, settingsHandle, localOverridesPath, hookOptions);
  }
  return saved;
}

export async function handlePreviewPolicies(
  input: RpcInput<typeof previewPoliciesRpc>,
  context: PluginHandlerContext,
  settingsHandle: PoliciesSettingsHandle,
  localOverridesPath?: string,
  hookOptions?: AgyHookOptions,
): Promise<RpcOutput<typeof previewPoliciesRpc>> {
  const [sharedSettings, localSnap, profiles] = await Promise.all([
    readPoliciesSettings(settingsHandle),
    readLocalHostOverrides(localOverridesPath),
    fetchHostProfiles(context.paseo),
  ]);

  const effective = input.ignoreLocalOverrides
    ? sharedSettings
    : mergeSettingsWithLocalOverrides(sharedSettings, localSnap.overrides);

  let agyHookAvailable: boolean | undefined;
  if (isAntigravityProvider(input.provider)) {
    const status = await inspectAgyHookStatus(hookOptions, localSnap.overrides.agyHookAutoInstall !== false);
    agyHookAvailable = input.ignoreLocalOverrides ? status.enabledInAgyConfig : isAgyHookAvailableForHost(status);
  }
  const { onDemandRules: _compiled, ...preview } = evaluatePolicies(
    effective,
    {
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      provider: input.provider,
      cwd: input.cwd,
      isSubagent: input.isSubagent,
      agyHookAvailable,
      overrides: input.overrides,
    },
    profiles,
  );
  return preview;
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

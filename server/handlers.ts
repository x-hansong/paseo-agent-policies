import { access, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { z } from "zod";
import type {
  PluginHandlerContext,
  PluginHookContext,
  PluginSessionOpenRequest,
  PluginSettings,
} from "@getpaseo/plugin/server";
import {
  AGY_SESSION_BUNDLE_ENV_VAR,
  POLICY_RUNTIME_STATE_METADATA_KEY,
  sessionPolicyRuntimeStateSchema,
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
  type ProviderReadinessMap,
  type ProviderReadinessState,
  type PolicyEvaluationContext,
  evaluatePolicies,
  extractPolicyDependencies,
  formatPolicyAttachmentItem,
  isAntigravityProvider,
  isDelegatedSubagent,
  mergeSettingsWithLocalOverrides,
  parseSessionOverrides,
} from "./engine.ts";
import {
  type AgyHookOptions,
  readPersistedSessionMetas,
  writeSessionMeta,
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

const rawAgentProfileSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  model: z.string().nullish(),
  modeId: z.string().nullish(),
  thinkingOptionId: z.string().nullish(),
  featureValues: z.record(z.string(), z.unknown()).nullish(),
  options: z.record(z.string(), z.unknown()).nullish(),
  systemPrompt: z.string().nullish(),
  notes: z.string().nullish(),
});

const rawDaemonConfigSchema = z.object({
  agentProfiles: z.array(z.unknown()).optional(),
  daemon: z
    .object({
      agentProfiles: z.array(z.unknown()).optional(),
    })
    .optional(),
});

function parseRawAgentProfiles(items: readonly unknown[]): HostAgentProfile[] {
  const parsed: HostAgentProfile[] = [];
  for (const item of items) {
    const res = rawAgentProfileSchema.safeParse(item);
    if (!res.success) continue;
    const p = res.data;
    parsed.push({
      id: p.id,
      name: p.name,
      provider: p.provider,
      model: p.model ?? null,
      modeId: p.modeId ?? null,
      thinkingOptionId: p.thinkingOptionId ?? null,
      featureValues: p.featureValues ?? null,
      options: p.options ?? null,
      systemPrompt: p.systemPrompt ?? null,
      notes: p.notes ?? null,
    });
  }
  return parsed;
}

async function readFallbackDaemonProfiles(paseoHomeDir?: string): Promise<HostAgentProfile[]> {
  const home = paseoHomeDir ?? (process.env.PASEO_HOME?.trim() || path.join(os.homedir(), ".paseo"));
  try {
    const raw: unknown = JSON.parse(await readFile(path.join(home, "config.json"), "utf8"));
    const cfg = rawDaemonConfigSchema.safeParse(raw);
    const list = cfg.success ? (cfg.data.daemon?.agentProfiles ?? cfg.data.agentProfiles) : undefined;
    return list ? parseRawAgentProfiles(list) : [];
  } catch {
    return [];
  }
}

export async function fetchHostProfiles(
  paseo: PluginHandlerContext["paseo"],
): Promise<HostAgentProfile[]> {
  try {
    const configRes = await paseo.config.get();
    return parseRawAgentProfiles(configRes.config.agentProfiles ?? []);
  } catch (err) {
    console.error(
      "[paseo-agent-policies] failed to read agentProfiles:",
      err instanceof Error ? err.message : String(err),
    );
    return [];
  }
}

export async function inspectHostProviderReadiness(
  paseo: PluginHandlerContext["paseo"],
  profiles: readonly HostAgentProfile[],
  options?: { cwd?: string; piAgentDir?: string },
): Promise<ProviderReadinessMap> {
  const snapshot = await paseo.providers?.snapshot?.(options?.cwd ? { cwd: options.cwd } : {})
    .catch(() => null) ?? null;
  const states: Record<string, ProviderReadinessState> = {};
  for (const entry of snapshot?.entries ?? []) {
    const enabled: unknown = entry.enabled;
    if (enabled === false || String(enabled).toLowerCase() === "disabled" ||
        String(entry.status ?? "").trim().toLowerCase() === "unavailable") {
      states[entry.provider.trim().toLowerCase()] = {
        status: "unready",
        reason: `Provider "${entry.provider}" 当前未启用或不可用（status: ${entry.status}）`,
      };
    }
  }
  if (states.pi || (options?.piAgentDir === undefined && snapshot === null)) return states;
  const vendors = new Set<string>();
  for (const profile of profiles) {
    if (profile.provider.trim().toLowerCase() !== "pi") continue;
    const match = /^([^/]+)\/(.+)$/.exec(profile.model?.trim() ?? "");
    if (match) vendors.add(match[1]!.trim());
  }
  if (!vendors.size) return states;

  const dir = options?.piAgentDir ?? (process.env.PI_CODING_AGENT_DIR?.trim() || path.join(os.homedir(), ".pi", "agent"));
  const auth = await readFile(path.join(dir, "auth.json"), "utf8")
    .then((raw): unknown => JSON.parse(raw))
    .catch(() => null);
  for (const vendor of vendors) {
    if (auth && typeof auth === "object" && !Array.isArray(auth) &&
        Object.hasOwn(auth, vendor) && (auth as Record<string, unknown>)[vendor]) continue;
    states["pi/" + vendor.toLowerCase()] = {
      status: "unready",
      reason: `当前主机 Pi 尚未登录 "${vendor}"（缺少 auth.json 凭据）`,
    };
  }
  return states;
}

function isAgyHookAvailableForHost(status: AgyHookStatus) {
  return status.enabledInAgyConfig && (status.installed || status.autoInstallEffective);
}

export interface TrackedActiveSession extends PolicyEvaluationContext {
  hookLoadedAtOpen: boolean;
  startupAlwaysIds: string[];
  turnGuardEnabled?: boolean;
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
  hydrated = false;
  hydration?: Promise<void>;
  legacyAgentIds = new Set<string>();

  protectedAgentIds(): Iterable<string> {
    return new Set([...this.contexts.keys(), ...this.legacyAgentIds]);
  }

  contexts = new Map<string, TrackedActiveSession>();
  profiles: HostAgentProfile[] = [];

  remember(
    session: PolicyEvaluationContext,
    profiles: HostAgentProfile[],
    options: { hookLoadedAtOpen?: boolean; startupAlwaysIds?: string[]; turnGuardEnabled?: boolean } = {},
  ): string | undefined {
    if (!isAntigravityProvider(session.provider)) return;
    this.profiles = profiles;
    this.contexts.delete(session.agentId);
    this.contexts.set(session.agentId, {
      ...session,
      hookLoadedAtOpen: options.hookLoadedAtOpen ?? true,
      startupAlwaysIds: options.startupAlwaysIds ?? [],
      ...(options.turnGuardEnabled !== undefined ? { turnGuardEnabled: options.turnGuardEnabled } : {}),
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

export async function ensureHydrated(sessions: ActiveSessions, hookOptions?: AgyHookOptions) {
  if (sessions.hydrated) return;
  sessions.hydration ??= readPersistedSessionMetas(hookOptions).then(({ metas, legacyBundleAgentIds }) => {
    const live = sessions.contexts;
    sessions.contexts = new Map();
    for (const { version, updatedAt, ...session } of metas) {
      if (!live.has(session.agentId)) sessions.remember(session, sessions.profiles, session);
    }
    for (const session of live.values()) sessions.remember(session, sessions.profiles, session);
    for (const id of legacyBundleAgentIds) {
      if (!sessions.contexts.has(id)) sessions.legacyAgentIds.add(id);
    }
    sessions.hydrated = true;
  });
  await sessions.hydration;
}

async function trackSession(
  sessions: ActiveSessions,
  session: TrackedActiveSession,
  profiles: HostAgentProfile[],
  hookOptions?: AgyHookOptions,
) {
  const evictedId = sessions.remember(session, profiles, session);
  sessions.legacyAgentIds.delete(session.agentId);
  if (evictedId !== undefined) {
    await removeSessionOnDemandBundle(evictedId, { ...hookOptions, keepRootClaim: true, removeMeta: true });
  }
  await writeSessionMeta({ ...session, version: 1, updatedAt: Date.now() }, hookOptions);
}

async function upgradeLegacySessions(sessions: ActiveSessions, hookOptions?: AgyHookOptions) {
  if (!sessions.legacyAgentIds.size || !sessions.paseo?.agents) return;
  const candidateAgents = new Map<
    string,
    {
      id: string;
      workspaceId?: string | null;
      provider: string;
      cwd: string;
      archivedAt?: string | null;
      labels?: Readonly<Record<string, string>>;
      metadata?: Readonly<Record<string, unknown>>;
    }
  >();

  if (typeof sessions.paseo.agents.ref === "function") {
    await Promise.all(
      [...sessions.legacyAgentIds].map(async (id) => {
        const fetched = await sessions.paseo?.agents?.ref?.(id)?.refresh?.().catch(() => null);
        if (fetched?.agent) {
          candidateAgents.set(fetched.agent.id, fetched.agent);
        }
      }),
    );
  }
  if (candidateAgents.size < sessions.legacyAgentIds.size && typeof sessions.paseo.agents.list === "function") {
    const options = { includeArchived: false, includeBackground: true, limit: 100 };
    const result = await sessions.paseo.agents.list(options).catch(() => null);
    for (const { agent } of result?.entries ?? []) {
      if (sessions.legacyAgentIds.has(agent.id) && !candidateAgents.has(agent.id)) {
        candidateAgents.set(agent.id, agent);
      }
    }
  }

  for (const agent of candidateAgents.values()) {
    if (!sessions.legacyAgentIds.has(agent.id)) continue;
    if (agent.archivedAt) {
      sessions.legacyAgentIds.delete(agent.id);
      await removeSessionOnDemandBundle(agent.id, hookOptions);
      continue;
    }
    if (!isAntigravityProvider(agent.provider)) continue;
    const runtime = sessionPolicyRuntimeStateSchema.pick({ alwaysIds: true }).safeParse(
      agent.metadata?.[POLICY_RUNTIME_STATE_METADATA_KEY],
    );
    await trackSession(
      sessions,
      {
        agentId: agent.id,
        workspaceId: agent.workspaceId ?? null,
        provider: agent.provider,
        cwd: agent.cwd,
        isSubagent: isDelegatedSubagent(agent.labels),
        overrides: parseSessionOverrides(agent.metadata),
        hookLoadedAtOpen: true,
        startupAlwaysIds: runtime.data?.alwaysIds ?? [],
      },
      sessions.profiles,
      hookOptions,
    );
  }
}

export async function refreshActiveSessionBundles(
  sessions: ActiveSessions,
  settingsHandle: PoliciesSettingsHandle,
  localOverridesPath?: string,
  hookOptions?: AgyHookOptions,
) {
  await ensureHydrated(sessions, hookOptions);
  if (sessions.paseo) {
    sessions.profiles = await fetchHostProfiles(sessions.paseo);
  } else if (!sessions.profiles.length) {
    sessions.profiles = await readFallbackDaemonProfiles(hookOptions?.paseoHomeDir);
  }
  await upgradeLegacySessions(sessions, hookOptions);
  if (!sessions.contexts.size) return;
  const [shared, { overrides }] = await Promise.all([
    readPoliciesSettings(settingsHandle),
    readLocalHostOverrides(localOverridesPath),
  ]);
  const effective = mergeSettingsWithLocalOverrides(shared, overrides);
  const status = await inspectAgyHookStatus(hookOptions, overrides.agyHookAutoInstall !== false);
  const probes = new Map<string, Promise<ProviderReadinessMap>>();
  await Promise.all(Array.from(sessions.contexts.values(), async session => {
    if (sessions.paseo && !probes.has(session.cwd)) {
      probes.set(session.cwd, inspectHostProviderReadiness(sessions.paseo, sessions.profiles, {
        cwd: session.cwd, piAgentDir: hookOptions?.piAgentDir,
      }));
    }
    const readiness = await probes.get(session.cwd);
    session.turnGuardEnabled = effective.enabled;
    await writeSessionMeta({ ...session, version: 1, updatedAt: Date.now() }, hookOptions);
    const agyHookAvailable = session.hookLoadedAtOpen && status.ready;
    const { onDemandRules } = evaluatePolicies(effective, { ...session, agyHookAvailable }, sessions.profiles, readiness);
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
  const readiness = await inspectHostProviderReadiness(context.paseo, profiles, {
    cwd: request.cwd, piAgentDir: hookOptions?.piAgentDir,
  });
  const evaluation = evaluatePolicies(effective, { ...session, agyHookAvailable }, profiles, readiness);
  const { injectedPrompt, onDemandRules } = evaluation;
  const startupAlwaysIds = evaluation.items
    .filter((item: PolicyEvaluationItem) => item.matched && item.effectiveDelivery === "always")
    .map((item: PolicyEvaluationItem) => item.id);
  let activeOnDemandIds: string[] = [];
  let bundlePath: string | undefined;
  if (isAgy && !hookSetupFailed) {
    bundlePath = resolveSessionBundlePath(request.agentId, hookOptions);
    try {
      if (sessions) {
        await ensureHydrated(sessions, hookOptions);
        await trackSession(
          sessions,
          { ...session, hookLoadedAtOpen, startupAlwaysIds, turnGuardEnabled: effective.enabled },
          profiles,
          hookOptions,
        );
      }
      const resetRootClaim = request.reason === "create";
      if (onDemandRules.length && hookLoadedAtOpen) {
        await writeSessionOnDemandBundle(request.agentId, onDemandRules, { ...hookOptions, resetRootClaim });
        activeOnDemandIds = onDemandRules.map((r) => r.id);
      } else {
        await removeSessionOnDemandBundle(request.agentId, { ...hookOptions, keepRootClaim: !resetRootClaim, removeMeta: false });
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

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function inspectPolicyDependencies(
  settingsHandle: PoliciesSettingsHandle,
  localOverridesPath?: string,
  homeDir = os.homedir(),
): Promise<NonNullable<RpcOutput<typeof inspectEnvironmentRpc>["policyDependencies"]>> {
  const effective = await readEffectiveSettings(settingsHandle, localOverridesPath);
  if (!effective.enabled) return [];

  const results: NonNullable<RpcOutput<typeof inspectEnvironmentRpc>["policyDependencies"]> = [];
  for (const rule of effective.policies) {
    if (!rule.enabled) continue;
    const deps = extractPolicyDependencies(rule);
    for (const dep of deps) {
      if (dep.kind === "agy-plugin") {
        const expectedPath = path.join(homeDir, ".gemini", "config", "plugins", dep.name);
        const installed = await pathExists(expectedPath);
        results.push({
          policyId: rule.id,
          policyName: rule.name,
          kind: dep.kind,
          name: dep.name,
          installed,
          expectedPath,
        });
      } else {
        const agentsPath = path.join(homeDir, ".agents", "skills", dep.name);
        const geminiPath = path.join(homeDir, ".gemini", "config", "skills", dep.name);
        const installed = (await pathExists(agentsPath)) || (await pathExists(geminiPath));
        results.push({
          policyId: rule.id,
          policyName: rule.name,
          kind: dep.kind,
          name: dep.name,
          installed,
          expectedPath: agentsPath,
        });
      }
    }
  }
  return results;
}

export async function handleInspectEnvironment(
  input: RpcInput<typeof inspectEnvironmentRpc>,
  context: PluginHandlerContext,
  settingsHandle?: PoliciesSettingsHandle,
  localOverridesPath?: string,
  homeDir?: string,
): Promise<RpcOutput<typeof inspectEnvironmentRpc>> {
  const { paseo } = context;
  const [profiles, providerSnap, policyDependencies] = await Promise.all([
    fetchHostProfiles(paseo),
    paseo.providers.snapshot(input.cwd ? { cwd: input.cwd } : {}).catch(() => null),
    settingsHandle
      ? inspectPolicyDependencies(settingsHandle, localOverridesPath, homeDir)
      : Promise.resolve([]),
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
    policyDependencies,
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
    input.ignoreLocalOverrides ? {} : await inspectHostProviderReadiness(context.paseo, profiles, {
      cwd: input.cwd, piAgentDir: hookOptions?.piAgentDir,
    }),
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

  const readiness = await inspectHostProviderReadiness(context.paseo, profiles);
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
      formatPolicyAttachmentItem(policy, evalContext, profiles, readiness),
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
    await inspectHostProviderReadiness(context.paseo, profiles, { cwd: input.cwd }),
  );

  return { item };
}

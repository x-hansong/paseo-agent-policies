import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  AGY_SESSION_BUNDLE_ENV_VAR,
  POLICY_OVERRIDES_METADATA_KEY,
} from "../shared/contracts.ts";
import { agentPoliciesSettingsSchema, DEFAULT_PSTACK_ROUTING_POLICY } from "../shared/settings.ts";
import {
  ensureAgyHookInstalled,
  inspectAgyHookStatus,
  pruneStaleSessionBundles,
  removeAgyHookInstalled,
  removeSessionOnDemandBundle,
  resolveSessionBundlePath,
  resolveSessionMetaPath,
  readPersistedSessionMetas,
  writeSessionOnDemandBundle,
} from "../server/agy-hook.ts";
import { evaluatePolicies, type OnDemandCompiledRule } from "../server/engine.ts";
import {
  ActiveSessions,
  handleAgentOpenBefore,
  inspectHostProviderReadiness,
  handlePreviewPolicies,
  handleSyncAgyHook,
  handleWriteLocalOverrides,
  refreshActiveSessionBundles,
} from "../server/handlers.ts";

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-agy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    local: path.join(root, "local.json"),
    options: { paseoHomeDir: root, piAgentDir: root, geminiConfigDir: path.join(root, "config"), cacheBaseDir: path.join(root, "cache") },
  };
}

const settings = agentPoliciesSettingsSchema.parse({
  policies: [{ ...DEFAULT_PSTACK_ROUTING_POLICY, enabled: true }],
});
const context = { agentId: "agent", provider: "antigravity", workspaceId: null, cwd: "/", isSubagent: false };
const evaluation = evaluatePolicies(settings, context, []);
const rule = evaluation.onDemandRules[0]!;
const post = {
  hookEventName: "PostToolUse",
  toolCall: { name: "read_file", args: { Path: "/home/me/.gemini/config/plugins/pstack/skills/poteto-mode/SKILL.md" } },
};
const pre = { hookEventName: "PreInvocation", invocationNum: 1 };
const prompt = { ...pre, invocationNum: 0, lastUserInput: "/poteto-mode 帮我重构" };
const injection = { injectSteps: [{ systemMessage: { systemMessage: evaluation.onDemandPrompt } }] };

function run(dir: string, file: string | undefined, payload: unknown) {
  const env = { ...process.env };
  if (file) env[AGY_SESSION_BUNDLE_ENV_VAR] = file;
  else delete env[AGY_SESSION_BUNDLE_ENV_VAR];
  const result = spawnSync(process.execPath, ["./hook.mjs"], {
    cwd: dir, env, encoding: "utf8", timeout: 5000,
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const output = JSON.parse(result.stdout);
  assert.equal(result.stdout, JSON.stringify(output) + "\n");
  return output;
}

async function session(t: TestContext, rules: OnDemandCompiledRule[] = [rule]) {
  const { root, options } = await fixture(t);
  const dir = await ensureAgyHookInstalled(options);
  const file = await writeSessionOnDemandBundle("../agent", rules, options);
  assert.equal(path.dirname(file), path.join(options.cacheBaseDir, "sessions"));
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  const invoke = (payload: object, conversationId = "root") => run(dir, file, {
    conversationId, artifactDirectoryPath: path.join(root, conversationId), ...payload,
  });
  return { root, file, options, invoke };
}

test("companion installs idempotently, validates strictly and removes cleanly", async t => {
  const { options } = await fixture(t);
  const before = await inspectAgyHookStatus(options);
  assert.equal(before.geminiConfigExists, false);
  assert.equal(before.installed, false);
  const dir = await ensureAgyHookInstalled(options);
  assert.deepEqual(await inspectAgyHookStatus(options), {
    enabledInAgyConfig: true, ready: true,
    pluginDir: dir, installed: true, version: "0.5.4", autoInstallEffective: true, geminiConfigExists: true,
  });
  const files = ["plugin.json", "hooks.json", "hook.mjs"].map(name => path.join(dir, name));
  for (const file of files) await utimes(file, 1, 1);
  await ensureAgyHookInstalled(options);
  for (const file of files) assert.equal((await stat(file)).mtimeMs, 1000);
  const validation = spawnSync("agy", ["plugin", "validate", "--strict", "--json", dir], { encoding: "utf8" });
  if ((validation.error as NodeJS.ErrnoException)?.code !== "ENOENT") {
    assert.ifError(validation.error);
    assert.equal(validation.status, 0, validation.stdout + validation.stderr);
    const report = JSON.parse(validation.stdout);
    assert.equal(report.components.hooks, 1);
    assert.ok(report.findings.every((finding: { severity: string }) => finding.severity === "note"));
  }
  await removeAgyHookInstalled(options);
  await removeAgyHookInstalled(options);
  assert.equal((await inspectAgyHookStatus(options)).installed, false);
});

test("drains large input without a bundle and fails open for missing or malformed input", async t => {
  const { root, options } = await fixture(t);
  const dir = await ensureAgyHookInstalled({ ...options, nodeExecPath: "/opt/paseo" });
  assert.deepEqual(run(dir, undefined, { input: "界".repeat(500000) }), {});
  const missing = path.join(root, "missing.json");
  assert.deepEqual(run(dir, missing, { ...prompt, conversationId: "c" }), {});
  assert.deepEqual(run(dir, missing, "{"), {});
  assert.deepEqual(run(dir, missing, prompt), {});
});

test("skill read queues a single injection, deduplicated across invocations and turns", async t => {
  const { invoke } = await session(t);
  assert.deepEqual(invoke(post), {});
  assert.deepEqual(invoke(post), {});
  assert.deepEqual(invoke(pre), injection);
  assert.deepEqual(invoke({ ...pre, invocationNum: 2 }), {});
  assert.deepEqual(invoke(prompt), {});
});

test("first-turn prompt injects immediately and deduplicates later reads without artifacts", async t => {
  const { invoke } = await session(t);
  const fallback = (event: object) => invoke({ ...event, artifactDirectoryPath: undefined });
  assert.deepEqual(fallback({ ...prompt, invocationNum: 1 }), {});
  assert.deepEqual(fallback(prompt), injection);
  assert.deepEqual(fallback(post), {});
  assert.deepEqual(fallback(pre), {});
});

test("root claim protects native child conversations across bundle refresh and resume", async t => {
  const rules: OnDemandCompiledRule[] = [rule,
    { ...rule, id: "child", agentRole: "subagents-only", renderedBlock: "child" },
    { ...rule, id: "all", agentRole: "all", renderedBlock: "all" },
  ];
  const { invoke, file, options } = await session(t, rules);
  assert.deepEqual(invoke({ hookEventName: "SessionStart" }), {});
  await writeSessionOnDemandBundle("../agent", rules, { ...options, resetRootClaim: false });
  assert.deepEqual(JSON.parse(await readFile(file + ".root.json", "utf8")), { rootConversationId: "root" });
  assert.deepEqual(invoke(post, "child"), {});
  const message = invoke(pre, "child").injectSteps[0].systemMessage.systemMessage;
  assert.equal(message, '<paseo-agent-policies count="1" delivery="on-demand">\nall\n</paseo-agent-policies>');
  assert.deepEqual(invoke(prompt, "child"), {});
  assert.match(invoke(prompt).injectSteps[0].systemMessage.systemMessage, /pstack-paseo-routing/);
  await writeSessionOnDemandBundle("../agent", [rule], { ...options, resetRootClaim: true });
  assert.deepEqual(invoke({ hookEventName: "SessionStart" }, "new-root"), {});
  assert.deepEqual(invoke(post, "new-child"), {});
  assert.deepEqual(invoke(pre, "new-child"), {});
  assert.deepEqual(invoke(prompt, "new-root"), injection);
});

test("failed reads neither queue nor consume the one-shot injection", async t => {
  const { invoke } = await session(t);
  for (const error of ["ENOENT", { code: "EACCES" }]) {
    assert.deepEqual(invoke({ ...post, error }), {});
    assert.deepEqual(invoke(pre), {});
  }
  assert.deepEqual(invoke({ ...post, error: "  " }), {});
  assert.deepEqual(invoke(pre), injection);
  assert.deepEqual(invoke(prompt), {});
});

test("expired bundles cannot inject even before the next pruning pass", async t => {
  const { file, invoke } = await session(t);
  const bundle = JSON.parse(await readFile(file, "utf8"));
  bundle.updatedAt = Date.now() - 15 * 86400000;
  await writeFile(file, JSON.stringify(bundle));
  assert.deepEqual(invoke(prompt), {});
  assert.deepEqual(invoke(post), {});
  bundle.updatedAt = Date.now();
  await writeFile(file, JSON.stringify(bundle));
  assert.deepEqual(invoke(pre), {});
  assert.deepEqual(invoke(prompt), injection);
});

test("plain ASCII prompts respect word and slash-command boundaries", async t => {
  const { invoke } = await session(t, [{ ...rule, promptPatterns: ["review", "/poteto-mode"], agentRole: "all" }]);
  const misses = ["preview", "overview", "reviewer", "/Users/apple/poteto-mode", "/poteto-mode-2"];
  for (const lastUserInput of misses) {
    assert.deepEqual(invoke({ ...prompt, lastUserInput }), {}, lastUserInput);
  }
  for (const [i, lastUserInput] of ["请帮我 review 一下", "code-review", "/poteto-mode 帮我重构"].entries()) {
    assert.deepEqual(invoke({ ...prompt, lastUserInput }, "hit-" + i), injection, lastUserInput);
  }
});

test("path exclusions, regex prompts and stale pending rules", async t => {
  const custom = { ...rule, filePatterns: ["/src", "!*/skip/?ile.md"], promptPatterns: ["/[/", "/^hello/i"] };
  const { invoke, options, file } = await session(t, [custom]);
  const read = (file_path: string) => invoke({ ...post, toolCall: { args: { file_path } } });
  read("/src/skip/file.md");
  assert.deepEqual(invoke(pre), {});
  read("/src/ok");
  await writeSessionOnDemandBundle("../agent", [], options);
  assert.deepEqual(invoke(pre), {});
  await writeSessionOnDemandBundle("../agent", [custom], options);
  assert.deepEqual(invoke(pre), {});
  assert.deepEqual(invoke({ ...prompt, lastUserInput: "HELLO" }), injection);
  await utimes(file, 1, 1);
  await pruneStaleSessionBundles(undefined, options);
  await assert.rejects(stat(file), { code: "ENOENT" });
  await assert.rejects(stat(file + ".root.json"), { code: "ENOENT" });
  await removeSessionOnDemandBundle("../agent", options);
});

async function launchFixture(t: TestContext) {
  const { options, local } = await fixture(t);
  const sessions = new ActiveSessions();
  const values = structuredClone(settings);
  const handle = {
    async read() { return { status: "ready" as const, revision: "1", values }; },
    subscribe: () => () => {},
  };
  const agentProfiles = [{ id: "123", name: "backend", provider: "codex", model: "test-model" }];
  const hook = {
    paseo: { config: { get: async () => ({ config: { agentProfiles } }) } },
  } as unknown as Parameters<typeof handleAgentOpenBefore>[1] & Parameters<typeof handlePreviewPolicies>[1];
  const open = (changes: Partial<Parameters<typeof handleAgentOpenBefore>[0]> = {}) => handleAgentOpenBefore({
    agentId: "agent", provider: "antigravity", cwd: "/", workspaceId: "ws", reason: "create",
    purpose: "interactive", title: "test", background: false, labels: {}, metadata: {},
    env: { EXISTING: "1" }, tools: [], mcpServers: {}, ...changes,
  }, hook, handle, local, options, sessions);
  const preview = (ignoreLocalOverrides = false) => handlePreviewPolicies({
    ...context, overrides: {}, ignoreLocalOverrides,
  }, hook, handle, local, options);
  const refresh = () => refreshActiveSessionBundles(sessions, handle, local, options);
  return { options, local, sessions, values, handle, agentProfiles, hook, open, preview, refresh };
}

test("preview and launch warn about unavailable providers and missing Pi credentials", async t => {
  const { hook, open, preview, options, agentProfiles, values } = await launchFixture(t);
  values.policies[0]!.bindings.profiles.backend = { id: "123", name: "backend" };
  const entry = { provider: "Codex", enabled: "enabled", status: "unavailable" };
  Object.assign(hook.paseo, { providers: { snapshot: async () => ({ entries: [entry] }) } });
  assert.match((await preview()).onDemandPrompt!, /前置不可用告警.*unavailable/);
  assert.doesNotMatch((await preview(true)).onDemandPrompt!, /前置不可用告警/);
  entry.status = "configured";
  entry.enabled = "disabled";
  assert.equal((await inspectHostProviderReadiness(hook.paseo, agentProfiles)).codex?.status, "unready");
  const file = (await open())?.env?.[AGY_SESSION_BUNDLE_ENV_VAR];
  assert.ok(file);
  assert.match(await readFile(file, "utf8"), /前置不可用告警/);

  Object.assign(agentProfiles[0]!, { provider: "pi", model: "openai-codex/astra" });
  const auth = path.join(options.piAgentDir, "auth.json");
  await writeFile(auth, "{}");
  assert.match((await preview()).onDemandPrompt!, /前置不可用告警.*尚未登录 "openai-codex"/);
  await open();
  assert.match(await readFile(file, "utf8"), /前置不可用告警.*尚未登录/);
  await writeFile(auth, JSON.stringify({ "openai-codex": { access: "stub" } }));
  assert.doesNotMatch((await preview()).onDemandPrompt!, /前置不可用告警|stub/);
  await open();
  assert.doesNotMatch(await readFile(file, "utf8"), /前置不可用告警|stub/);
});

test("reload recovers a session even while its bundle is disabled and protects its claim", async t => {
  const { open, handle, local, options, values, hook } = await launchFixture(t);
  const file = (await open())?.env?.[AGY_SESSION_BUNDLE_ENV_VAR];
  assert.ok(file);
  const meta = resolveSessionMetaPath("agent", options);
  if (process.platform !== "win32") assert.equal((await stat(meta)).mode & 0o777, 0o600);
  await writeFile(file + ".root.json", "claim");
  const recovered = new ActiveSessions();
  recovered.paseo = hook.paseo;
  values.policies[0]!.template = "updated after reload";
  await refreshActiveSessionBundles(recovered, handle, local, options);
  assert.match(await readFile(file, "utf8"), /updated after reload/);
  values.enabled = false;
  await refreshActiveSessionBundles(recovered, handle, local, options);
  await assert.rejects(stat(file), { code: "ENOENT" });
  await utimes(meta, 1, 1);
  await utimes(file + ".root.json", 1, 1);
  await pruneStaleSessionBundles(undefined, options, recovered.protectedAgentIds());
  assert.equal(await readFile(file + ".root.json", "utf8"), "claim");
  assert.ok(await stat(meta));
  values.enabled = true;
  values.policies[0]!.bindings.profiles.backend = { id: "", name: "DiskProfile" };
  values.policies[0]!.template = "updated after reload {{profile:backend}}";
  await writeFile(path.join(options.paseoHomeDir, "config.json"), JSON.stringify({
    daemon: {
      agentProfiles: [{ id: "disk_1", name: "DiskProfile", provider: "codex", model: "disk-model" }],
    },
  }));
  await refreshActiveSessionBundles(new ActiveSessions(), handle, local, options);
  const refreshed = await readFile(file, "utf8");
  assert.match(refreshed, /updated after reload/);
  assert.match(refreshed, /codex\/disk-model/);
});

test("legacy bundle upgrades from the host agent list and archive removes all state", async t => {
  const { handle, local, options, hook } = await launchFixture(t);
  const file = await writeSessionOnDemandBundle("agent", [rule], options);
  const dir = await ensureAgyHookInstalled(options);
  assert.ok(run(dir, file, { ...prompt, conversationId: "root" }).injectSteps);
  const sessions = new ActiveSessions();
  await refreshActiveSessionBundles(sessions, handle, local, options);
  assert.deepEqual([...sessions.protectedAgentIds()], ["agent"]);
  sessions.paseo = hook.paseo;
  const agent = {
    id: "agent", provider: "antigravity", cwd: "/", workspaceId: "ws",
    metadata: { "paseo-agent-policies.runtime-state": { alwaysIds: ["startup"], onDemandIds: [] } },
  };
  Object.assign(hook.paseo, { agents: { list: async () => ({ entries: [{ agent }] }) } });
  await refreshActiveSessionBundles(sessions, handle, local, options);
  assert.equal(sessions.legacyAgentIds.size, 0);
  assert.deepEqual((await readPersistedSessionMetas(options)).metas[0]?.startupAlwaysIds, ["startup"]);
  const convDir = path.join(path.dirname(file), "conv-state");
  assert.equal((await readdir(convDir)).length, 1);
  await removeSessionOnDemandBundle("agent", options);
  for (const target of [file, file + ".root.json", resolveSessionMetaPath("agent", options)]) {
    await assert.rejects(stat(target), { code: "ENOENT" });
  }
  assert.deepEqual(await readdir(convDir), []);
});

test("subagents-only reaches the Paseo child's primary conversation but not native children", async t => {
  const { values, open, options } = await launchFixture(t);
  values.policies[0]!.scope.agentRole = "subagents-only";
  const request = await open({ labels: { "paseo.parent-agent-id": "parent_1" } });
  const file = request?.env?.[AGY_SESSION_BUNDLE_ENV_VAR];
  assert.ok(file);
  const { pluginDir } = await inspectAgyHookStatus(options);
  const primary = run(pluginDir, file, { ...prompt, conversationId: "primary" });
  assert.match(primary.injectSteps[0].systemMessage.systemMessage, /pstack-paseo-routing/);
  assert.deepEqual(run(pluginDir, file, { ...prompt, conversationId: "child" }), {});
});

test("first on-demand policy can activate in an already open session", async t => {
  const { values, open, refresh, options } = await launchFixture(t);
  values.policies[0]!.enabled = false;
  const file = await writeSessionOnDemandBundle("agent", [rule], options);
  await removeSessionOnDemandBundle("agent", options);
  await writeFile(file + ".root.json", "stale");
  const request = await open();
  assert.equal(request?.env?.[AGY_SESSION_BUNDLE_ENV_VAR], file);
  const { pluginDir, ready } = await inspectAgyHookStatus(options);
  assert.equal(ready, true);
  await assert.rejects(stat(file), { code: "ENOENT" });
  await assert.rejects(stat(file + ".root.json"), { code: "ENOENT" });
  run(pluginDir, file, { hookEventName: "SessionStart", conversationId: "primary" });
  values.policies[0]!.enabled = true;
  await refresh();
  assert.deepEqual(run(pluginDir, file, { ...prompt, conversationId: "child" }), {});
  assert.ok(run(pluginDir, file, { ...prompt, conversationId: "primary" }).injectSteps);
  values.enabled = false;
  await refresh();
  await assert.rejects(stat(file), { code: "ENOENT" });
  assert.ok(await stat(file + ".root.json"));
});

test("removed and config-disabled hooks suppress preview and live delivery", async t => {
  const { open, preview, refresh, options, local } = await launchFixture(t);
  const file = (await open())?.env?.[AGY_SESSION_BUNDLE_ENV_VAR];
  assert.ok(file);
  await writeFile(file + ".root.json", "claim");
  const removed = await handleSyncAgyHook({ action: "remove" }, local, options);
  assert.equal(removed.ready, false);
  assert.equal((await preview()).items[0]?.reason, "hook-disabled");
  assert.equal((await preview(true)).items[0]?.reason, "matched-on-demand");
  await refresh();
  await assert.rejects(stat(file), { code: "ENOENT" });
  assert.equal(await readFile(file + ".root.json", "utf8"), "claim");
  // Opening while hook is removed reserves env path, marks hookLoadedAtOpen=false until reopened after reinstall
  const openedWhileRemoved = await open();
  assert.equal(openedWhileRemoved?.env?.[AGY_SESSION_BUNDLE_ENV_VAR], file);
  await handleSyncAgyHook({ action: "install" }, local, options);
  await refresh();
  await assert.rejects(stat(file), { code: "ENOENT" });
  // Reopening after reinstall loads the hook and writes the bundle
  await open();
  assert.ok(await stat(file));
  await writeFile(path.join(options.geminiConfigDir, "config.json"), JSON.stringify({
    plugins: { "paseo-agent-policies": { enabled: false } },
  }));
  const status = await inspectAgyHookStatus(options);
  assert.equal(status.installed, true);
  assert.equal(status.enabledInAgyConfig, false);
  assert.equal(status.ready, false);
  assert.equal((await preview()).items[0]?.reason, "hook-disabled");
  assert.equal((await preview(true)).items[0]?.reason, "hook-disabled");
  await refresh();
  await assert.rejects(stat(file), { code: "ENOENT" });
  const openedWhileDisabled = await open();
  assert.equal(openedWhileDisabled?.env?.[AGY_SESSION_BUNDLE_ENV_VAR], file);
  await assert.rejects(stat(file), { code: "ENOENT" });
});

test("periodic pruning protects active sessions root claims and fallback conv-state deduplication", async t => {
  const { open, refresh, sessions, options } = await launchFixture(t);
  const pluginDir = await ensureAgyHookInstalled(options);
  const file = (await open())?.env?.[AGY_SESSION_BUNDLE_ENV_VAR];
  assert.ok(file);

  // Claim root and trigger once via fallback conv-state (no artifactDirectoryPath)
  assert.deepEqual(run(pluginDir, file, { hookEventName: "SessionStart", conversationId: "root" }), {});
  assert.ok(run(pluginDir, file, { ...prompt, conversationId: "root" }).injectSteps);
  assert.deepEqual(run(pluginDir, file, { ...prompt, conversationId: "root" }), {});

  // Simulate 15 days passing on disk while session remains in ActiveSessions
  await utimes(file, 1, 1);
  await utimes(file + ".root.json", 1, 1);
  const convStateDir = path.join(path.dirname(file), "conv-state");
  const stem = path.basename(file, ".json");
  const convFile = path.join(
    convStateDir,
    `${stem}-${(await import("node:crypto")).createHash("sha256").update("root").digest("hex").slice(0, 24)}.json`,
  );
  await utimes(convFile, 1, 1);

  await pruneStaleSessionBundles(undefined, options, sessions.contexts.keys());
  assert.ok(await stat(file + ".root.json"));
  assert.ok(await stat(convFile));

  // Refresh settings to renew bundle timestamp: child still blocked by root claim, and root still deduplicated
  await refresh();
  assert.deepEqual(run(pluginDir, file, { hookEventName: "SessionStart", conversationId: "child" }), {});
  assert.deepEqual(run(pluginDir, file, { ...prompt, conversationId: "child" }), {});
  assert.deepEqual(run(pluginDir, file, { ...prompt, conversationId: "root" }), {});
});

test("refresh resolves profiles added after launch", async t => {
  const { open, values, agentProfiles, refresh } = await launchFixture(t);
  values.policies[0]!.bindings.profiles.backend = { id: "new", name: "new" };
  const file = (await open())?.env?.[AGY_SESSION_BUNDLE_ENV_VAR];
  assert.ok(file);
  assert.doesNotMatch(await readFile(file, "utf8"), /codex\/newmodel/);
  agentProfiles.push({ id: "new", name: "new", provider: "codex", model: "newmodel" });
  await refresh();
  assert.match(await readFile(file, "utf8"), /codex\/newmodel/);
});

test("only Antigravity sessions count toward eviction and eviction removes the bundle", async t => {
  const { open, sessions, options } = await launchFixture(t);
  await open();
  const file = resolveSessionBundlePath("agent", options);
  assert.ok(await stat(file));
  await writeFile(file + ".root.json", "claim");
  for (let i = 0; i < 300; i++) await open({ agentId: `codex-${i}`, provider: "codex" });
  assert.equal(sessions.contexts.size, 1);
  assert.ok(sessions.contexts.has("agent"));
  for (let i = 1; i < 1024; i++) sessions.remember({ ...context, agentId: `agy-${i}` }, []);
  assert.equal(sessions.contexts.size, 1024);
  await open({ agentId: "overflow" });
  assert.equal(sessions.contexts.size, 1024);
  assert.equal(sessions.contexts.has("agent"), false);
  await assert.rejects(stat(file), { code: "ENOENT" });
  assert.equal(await readFile(file + ".root.json", "utf8"), "claim");
});

test("hook setup failure preserves startup and forced policies", async t => {
  const { open, options, values } = await launchFixture(t);
  await writeFile(options.geminiConfigDir, "not a directory");
  values.policies.push({ ...values.policies[0]!, id: "startup", template: "startup text",
    delivery: { mode: "always", filePatterns: [], promptPatterns: [] } });
  values.policies.push({ ...values.policies[0]!, id: "forced", template: "forced text" });
  const log = t.mock.method(console, "error", () => {});
  const request = await open({ metadata: { [POLICY_OVERRIDES_METADATA_KEY]: { forced: "enable" } } });
  assert.equal(log.mock.calls[0]?.arguments[0], "[paseo-agent-policies] on-demand hook setup failed:");
  assert.match(request?.appendSystemPrompt?.[0] ?? "", /startup text/);
  assert.match(request?.appendSystemPrompt?.[0] ?? "", /forced text/);
  assert.equal(request?.env?.[AGY_SESSION_BUNDLE_ENV_VAR], undefined);
});

test("interactive launch, host opt-out, live settings and Composer force-on", async t => {
  const { options, local, sessions, values, handle, open } = await launchFixture(t);
  const request = await open();
  assert.equal(request?.appendSystemPrompt, undefined);
  assert.equal(request?.env?.EXISTING, "1");
  const file = request?.env?.[AGY_SESSION_BUNDLE_ENV_VAR];
  assert.ok(file);
  assert.equal((await inspectAgyHookStatus(options)).installed, true);
  assert.match(await readFile(file, "utf8"), /codex\/test-model/);
  await writeFile(file + ".root.json", "claim");
  values.policies[0]!.template = "edited {{var:extra_notes}}";
  await refreshActiveSessionBundles(sessions, handle, local, options);
  assert.match(await readFile(file, "utf8"), /edited/);
  await handleWriteLocalOverrides({ overrides: { version: 1, policies: {
    [rule.id]: { profiles: {}, vars: { extra_notes: "local-update" } },
  } } }, local, options, sessions, handle);
  assert.match(await readFile(file, "utf8"), /edited local-update/);
  assert.equal(await readFile(file + ".root.json", "utf8"), "claim");
  const removed = await handleSyncAgyHook({ action: "remove" }, local, options);
  assert.equal(removed.autoInstallEffective, false);
  const { overrides } = await handleWriteLocalOverrides({
    overrides: { version: 1, policies: {} },
  }, local, options);
  assert.equal(overrides.agyHookAutoInstall, false);
  await open();
  assert.equal((await inspectAgyHookStatus(options)).installed, false);
  const installed = await handleSyncAgyHook({ action: "install" }, local, options);
  assert.equal(installed.autoInstallEffective, true);
  assert.equal(installed.installed, true);
  const forced = await open({ metadata: { [POLICY_OVERRIDES_METADATA_KEY]: { [rule.id]: "enable" } } });
  assert.match(forced?.appendSystemPrompt?.[0] ?? "", /edited/);
  assert.equal(forced?.env?.[AGY_SESSION_BUNDLE_ENV_VAR], file);
  await assert.rejects(stat(file), { code: "ENOENT" });
});

test("PreToolUse guard blocks mixing Paseo create_agent with native async tools in the same turn", async t => {
  const { invoke } = await session(t);
  const preTool = (name: string, args: Record<string, unknown> = {}, id = "t1") =>
    invoke({ hookEventName: "PreToolUse", toolCall: { id, name, args } });
  const postTool = (name: string, args: Record<string, unknown> = {}, id = "t1", error?: unknown) =>
    invoke({ hookEventName: "PostToolUse", toolCall: { id, name, args }, ...(error !== undefined ? { error } : {}) });

  // New turn -> call Paseo create_agent via call_mcp_tool -> blocks invoke_subagent, run_workflow, swarm(add)
  assert.deepEqual(invoke({ hookEventName: "PreInvocation", invocationNum: 0 }), {});
  assert.deepEqual(preTool("call_mcp_tool", { ServerName: "paseo", ToolName: "create_agent", Arguments: { title: "worker" } }, "c1"), {});
  assert.deepEqual(postTool("call_mcp_tool", { ServerName: "paseo", ToolName: "create_agent", Arguments: { title: "worker" } }, "c1"), {});
  assert.equal(preTool("invoke_subagent", { TypeName: "self" }, "s1").decision, "deny");
  assert.equal(preTool("run_workflow", { Script: "" }, "w1").decision, "deny");
  assert.equal(preTool("swarm", { action: "add", name: "a" }, "sw1").decision, "deny");
  // Non-launching swarm action stays allowed
  assert.deepEqual(preTool("swarm", { action: "status" }, "sw2"), {});
  // Still blocked on later invocation within the same turn
  assert.deepEqual(invoke({ hookEventName: "PreInvocation", invocationNum: 1 }), {});
  assert.equal(preTool("invoke_subagent", { TypeName: "self" }, "s2").decision, "deny");
  // Native child conversations are not blocked by parent's guard
  assert.deepEqual(invoke({ hookEventName: "PreToolUse", toolCall: { id: "ch1", name: "invoke_subagent", args: {} } }, "child"), {});

  // Turn ends (Stop with fullyIdle=true) -> next turn is clean
  assert.deepEqual(invoke({ hookEventName: "Stop", fullyIdle: true, terminationReason: "NO_TOOL_CALL" }), {});
  assert.deepEqual(preTool("invoke_subagent", { TypeName: "research" }, "s3"), {});
  // Parallel mix in the same invocation (invoke_subagent first, then create_agent) is denied
  assert.equal(
    preTool("call_mcp_tool", { ServerName: "paseo", ToolName: "tool_call", Arguments: JSON.stringify({ name: "create_agent", arguments: "{}" }) }, "c2").decision,
    "deny",
  );
  // Earlier invocation's research returned -> later invocation calling create_agent is allowed
  assert.deepEqual(invoke({ hookEventName: "PreInvocation", invocationNum: 1 }), {});
  assert.deepEqual(preTool("mcp_paseo_tool_call", { name: "create_agent", arguments: { title: "impl" } }, "c3"), {});
  // Failed create_agent rolls back the turn lock so native fallback works
  assert.deepEqual(postTool("mcp_paseo_tool_call", { name: "create_agent", arguments: { title: "impl" } }, "c3", "schema error"), {});
  assert.deepEqual(preTool("invoke_subagent", { TypeName: "research" }, "s4"), {});

  // Next turn resets via PreInvocation(invocationNum: 0); subscribe: false does not lock the turn
  assert.deepEqual(invoke({ hookEventName: "PreInvocation", invocationNum: 0 }), {});
  assert.deepEqual(preTool("mcp_paseo_create_agent", { title: "fire-and-forget", subscribe: false }, "c4"), {});
  assert.deepEqual(preTool("invoke_subagent", { TypeName: "research" }, "s5"), {});
});

test("PreToolUse turn guard works in always-only sessions and disables when master switch is off", async t => {
  const { open, refresh, values, options } = await launchFixture(t);
  values.policies[0]!.delivery = { mode: "always", filePatterns: [], promptPatterns: [] };
  const request = await open();
  const file = request?.env?.[AGY_SESSION_BUNDLE_ENV_VAR];
  assert.ok(file);
  await assert.rejects(stat(file), { code: "ENOENT" });
  const { pluginDir } = await inspectAgyHookStatus(options);
  const call = (payload: object) => run(pluginDir, file, { conversationId: "root", ...payload });

  assert.deepEqual(call({ hookEventName: "SessionStart" }), {});
  assert.deepEqual(call({ hookEventName: "PreToolUse", toolCall: { id: "c1", name: "mcp_paseo_create_agent", args: { title: "a" } } }), {});
  assert.equal(call({ hookEventName: "PreToolUse", toolCall: { id: "s1", name: "invoke_subagent", args: {} } }).decision, "deny");

  // Disabling master switch turns off the guard cleanly
  values.enabled = false;
  await refresh();
  assert.deepEqual(call({ hookEventName: "PreToolUse", toolCall: { id: "s2", name: "invoke_subagent", args: {} } }), {});
});

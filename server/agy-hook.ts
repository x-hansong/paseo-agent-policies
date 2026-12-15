import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { AGY_SESSION_BUNDLE_ENV_VAR, type AgyHookStatus, sessionPolicyOverridesMapSchema } from "../shared/contracts.ts";
import type { OnDemandCompiledRule } from "./engine.ts";

export const AGY_HOOK_PLUGIN_VERSION = "0.5.0";
const pluginName = "paseo-agent-policies";

export interface AgyHookOptions {
  piAgentDir?: string;
  geminiConfigDir?: string;
  cacheBaseDir?: string;
  nodeExecPath?: string;
}

function paths(options: AgyHookOptions) {
  const config = options.geminiConfigDir ?? path.join(os.homedir(), ".gemini", "config");
  const xdg = process.env.XDG_CACHE_HOME?.trim();
  const cache = options.cacheBaseDir ?? path.join(xdg ? path.resolve(xdg) : path.join(os.homedir(), ".cache"), pluginName);
  return {
    config,
    pluginDir: path.join(config, "plugins", pluginName),
    sessions: path.join(cache, "sessions"),
  };
}

function hookCommand(execPath: string) {
  const binary = path.basename(execPath).toLowerCase();
  const fallback = "node ./hook.mjs";
  if (process.platform === "win32") {
    return binary === "node.exe" ? `"${execPath}" ./hook.mjs` : fallback;
  }
  const escaped = execPath.replace(/["\\$`]/g, "\\$&");
  const preferred = binary === "node" ? `"${escaped}" ./hook.mjs || ` : "";
  return `${preferred}${fallback} || printf '%s\\n' '{}'`;
}

// Standalone ESM: the companion runs outside Paseo and only consumes rendered blocks.
const hookSource = String.raw`import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";

function normalize(value) {
  const p = value.trim().replaceAll("\\", "/");
  if (p === "~" || p.startsWith("~/")) {
    return (os.homedir().replaceAll("\\", "/") + p.slice(1)).replace(/\/{2,}/g, "/");
  }
  return p.replace(/\/+$/, "") || "/";
}

function matchesFile(patterns, target) {
  if (!patterns.length || !target) return false;
  const file = normalize(target).toLowerCase();
  let included = false;
  let hasPositive = false;
  for (const raw of patterns) {
    const exclude = raw.startsWith("!") && raw.length > 1;
    if (!exclude) hasPositive = true;
    const p = normalize(exclude ? raw.slice(1) : raw).toLowerCase();
    let match;
    if (p.includes("*") || p.includes("?")) {
      const body = Array.from(p, c => c === "*" ? ".*" : c === "?" ? "." :
        c.replace(/[.+^$()|{}[\]\\]/g, "\\$&")).join("");
      const anchored = p.startsWith("/") || p.startsWith("*");
      match = new RegExp(anchored ? "^" + body + "$" : "(?:^|/)" + body + "(?:$|/)", "i").test(file);
    } else {
      match = p.startsWith("/") ? file === p || file.startsWith(p + "/") : file.includes(p);
    }
    if (match && exclude) return false;
    if (match) included = true;
  }
  return !hasPositive || included;
}

function matchesPrompt(pattern, input) {
  const literal = /^\/(.+)\/([a-z]*)$/i.exec(pattern);
  if (literal) {
    try { return new RegExp(literal[1], literal[2]).test(input); }
    catch { return false; }
  }
  const esc = value => value.replace(/[.*+?^$()|{}[\]\\]/g, "\\$&");
  if (/^[a-z0-9][a-z0-9_-]*$/i.test(pattern)) {
    return new RegExp("(?<![a-z0-9_])" + esc(pattern) + "(?![a-z0-9_])", "i").test(input);
  }
  if (/^\/[a-z0-9][a-z0-9_-]*$/i.test(pattern)) {
    return new RegExp("(?<![a-z0-9_/])" + esc(pattern) + "(?![a-z0-9_-])", "i").test(input);
  }
  return input.toLowerCase().includes(pattern.toLowerCase());
}

function read(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

const MAX_BUNDLE_AGE_MS = 14 * 86400000;

function run(sessionFile, payload) {
  const { conversationId, artifactDirectoryPath, hookEventName, toolCall, lastUserInput } = payload;
  if (!conversationId) return {};
  // Claim the primary conversation even before the first policy is enabled.
  if (hookEventName === "SessionStart") {
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true, mode: 0o700 });
  } else if (!fs.existsSync(sessionFile)) return {};
  const claim = sessionFile + ".root.json";
  let rootConversationId = conversationId;
  try {
    fs.writeFileSync(claim, JSON.stringify({ rootConversationId }), { flag: "wx", mode: 0o600 });
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    rootConversationId = read(claim).rootConversationId;
  }
  const child = Boolean(rootConversationId && rootConversationId !== conversationId);
  if (hookEventName !== "PostToolUse" && hookEventName !== "PreInvocation") return {};
  const bundle = read(sessionFile);
  if (typeof bundle.updatedAt === "number" && Date.now() - bundle.updatedAt > MAX_BUNDLE_AGE_MS) return {};
  const stateFile = artifactDirectoryPath
    ? path.join(artifactDirectoryPath, "scratch", ".paseo-agent-policies-state.json")
    : path.join(path.dirname(sessionFile), "conv-state",
        path.basename(sessionFile, ".json") + "-" +
        createHash("sha256").update(conversationId).digest("hex").slice(0, 24) + ".json");
  const state = fs.existsSync(stateFile) ? read(stateFile) : null;
  const current = state?.conversationId === conversationId ? state : null;
  const injected = new Set(current?.injectedIds);
  const pending = new Set(current?.pendingIds);
  function save() {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    const temp = stateFile + "." + randomUUID() + ".tmp";
    const data = { conversationId, injectedIds: [...injected], pendingIds: [...pending] };
    fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
    fs.renameSync(temp, stateFile);
  }
  // Paseo already filtered roles. Only "all" propagates to native children.
  const eligible = bundle.rules.filter(rule => !injected.has(rule.id) &&
    (rule.agentRole === "all" || !child));
  if (hookEventName === "PostToolUse") {
    if (typeof payload.error === "string" ? payload.error.trim().length > 0 : Boolean(payload.error)) return {};
    const args = toolCall?.args;
    const target = ["Path", "AbsolutePath", "File", "file_path", "path", "TargetFile"]
      .map(key => args?.[key]).find(value => typeof value === "string" && value.trim());
    const before = pending.size;
    for (const rule of eligible) {
      if (matchesFile(rule.filePatterns, target)) pending.add(rule.id);
    }
    if (pending.size !== before) save();
    return {};
  }
  const checkPrompt = (payload.invocationNum ?? 0) === 0 &&
    typeof lastUserInput === "string" && lastUserInput.trim().length > 0;
  const blocks = [];
  for (const rule of eligible) {
    if (injected.has(rule.id)) continue;
    if (pending.has(rule.id) || (checkPrompt && rule.promptPatterns.some(p => matchesPrompt(p, lastUserInput)))) {
      injected.add(rule.id);
      blocks.push(rule.renderedBlock);
    }
  }
  if (blocks.length || pending.size) {
    pending.clear();
    save();
  }
  if (!blocks.length) return {};
  const systemMessage = '<paseo-agent-policies count="' + blocks.length + '" delivery="on-demand">\n' +
    blocks.join("\n\n") + "\n</paseo-agent-policies>";
  return { injectSteps: [{ systemMessage: { systemMessage } }] };
}

try {
  const sessionFile = process.env.${AGY_SESSION_BUNDLE_ENV_VAR};
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    if (sessionFile) input += chunk;
  }
  const result = sessionFile ? run(sessionFile, JSON.parse(input)) : {};
  process.stdout.write(JSON.stringify(result) + "\n");
} catch {
  process.stdout.write("{}\n");
}
`;

function pluginFiles(options: AgyHookOptions) {
  const manifest = {
    name: pluginName,
    version: AGY_HOOK_PLUGIN_VERSION,
    description: "Managed by Paseo Agent Policies for on-demand lifecycle hook injection.",
  };
  const command = { type: "command", command: hookCommand(options.nodeExecPath ?? process.execPath), timeout: 5 };
  const hooks = {
    "paseo-agent-policies-on-demand": {
      SessionStart: [command],
      PostToolUse: [{ matcher: "read_file|view_file|view_file_outline|view_code_item", hooks: [command] }],
      PreInvocation: [command],
    },
  };
  return {
    "hook.mjs": hookSource,
    "hooks.json": JSON.stringify(hooks, null, 2) + "\n",
    "plugin.json": JSON.stringify(manifest, null, 2) + "\n",
  };
}

async function atomicWrite(file: string, content: string) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, content, { flag: "wx", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

export async function inspectAgyHookStatus(options: AgyHookOptions = {}, autoInstallEffective = true): Promise<AgyHookStatus> {
  const { config, pluginDir } = paths(options);
  const geminiConfigExists = await stat(config).then(s => s.isDirectory(), () => false);
  const [manifestText, hooks, script] = await Promise.all(
    ["plugin.json", "hooks.json", "hook.mjs"].map(name =>
      readFile(path.join(pluginDir, name), "utf8").catch(() => null)),
  );
  let version: string | null = null;
  try {
    const manifest = JSON.parse(manifestText ?? "{}");
    if (typeof manifest.version === "string") version = manifest.version;
  } catch { /* Partial installs are repaired by ensureAgyHookInstalled. */ }
  const configText = await readFile(path.join(config, "config.json"), "utf8").catch(() => null);
  let enabledInAgyConfig = true;
  if (configText) {
    try {
      enabledInAgyConfig = JSON.parse(configText)?.plugins?.[pluginName]?.enabled !== false;
    } catch { /* Only an explicit false disables delivery. */ }
  }
  const installed = Boolean(version && hooks && script);
  return {
    installed,
    enabledInAgyConfig,
    ready: installed && enabledInAgyConfig,
    autoInstallEffective,
    geminiConfigExists,
    pluginDir,
    version,
  };
}

export async function ensureAgyHookInstalled(options: AgyHookOptions = {}) {
  const { pluginDir } = paths(options);
  await mkdir(pluginDir, { recursive: true });
  for (const [name, content] of Object.entries(pluginFiles(options))) {
    const file = path.join(pluginDir, name);
    if (await readFile(file, "utf8").catch(() => null) !== content) await atomicWrite(file, content);
  }
  return pluginDir;
}

export async function removeAgyHookInstalled(options: AgyHookOptions = {}) {
  await rm(paths(options).pluginDir, { recursive: true, force: true });
}

export function resolveSessionBundlePath(agentId: string, options: AgyHookOptions = {}): string {
  const key = createHash("sha256").update(agentId).digest("hex");
  return path.join(paths(options).sessions, `${key}.json`);
}

const sessionIdentity = z.object({
  updatedAt: z.number(),
  agentId: z.string(),
});

const sessionMetaSchema = sessionIdentity.extend({
  version: z.literal(1),
  workspaceId: z.string().nullable(),
  provider: z.string(),
  cwd: z.string(),
  isSubagent: z.boolean(),
  overrides: sessionPolicyOverridesMapSchema.optional(),
  hookLoadedAtOpen: z.boolean(),
  startupAlwaysIds: z.array(z.string()),
});

export interface PersistedSessionMeta extends z.output<typeof sessionMetaSchema> {}

export function resolveSessionMetaPath(agentId: string, options: AgyHookOptions = {}) {
  return resolveSessionBundlePath(agentId, options).replace(/\.json$/, ".meta.json");
}

export async function writeSessionMeta(meta: PersistedSessionMeta, options: AgyHookOptions = {}) {
  const file = resolveSessionMetaPath(meta.agentId, options);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await atomicWrite(file, JSON.stringify(sessionMetaSchema.parse(meta)));
}

export async function readPersistedSessionMetas(options: AgyHookOptions = {}, maxAgeMs = 14 * 86400000) {
  const { sessions } = paths(options);
  const names = new Set(await readdir(sessions).catch(() => []));
  const metas: PersistedSessionMeta[] = [];
  const legacyBundleAgentIds: string[] = [];
  const cutoff = Date.now() - maxAgeMs;
  for (const name of names) {
    if (!name.endsWith(".json") || name.endsWith(".root.json")) continue;
    const isMeta = name.endsWith(".meta.json");
    if (!isMeta && names.has(name.replace(/\.json$/, ".meta.json"))) continue;
    try {
      const data: unknown = JSON.parse(await readFile(path.join(sessions, name), "utf8"));
      if (isMeta) {
        const meta = sessionMetaSchema.parse(data);
        if (meta.updatedAt > cutoff) metas.push(meta);
      } else {
        const bundle = sessionIdentity.parse(data);
        if (bundle.updatedAt > cutoff) legacyBundleAgentIds.push(bundle.agentId);
      }
    } catch {
      // Ignore corrupt or concurrently removed cache entries independently.
    }
  }
  metas.sort((a, b) => a.updatedAt - b.updatedAt);
  return { metas, legacyBundleAgentIds };
}

export async function writeSessionOnDemandBundle(
  agentId: string,
  rules: readonly OnDemandCompiledRule[],
  options: AgyHookOptions & { resetRootClaim?: boolean } = {},
) {
  const file = resolveSessionBundlePath(agentId, options);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  if (options.resetRootClaim) await rm(`${file}.root.json`, { force: true });
  await atomicWrite(file, JSON.stringify({ version: 1, agentId, updatedAt: Date.now(), rules }));
  return file;
}

export async function removeSessionOnDemandBundle(agentId: string, options: AgyHookOptions & { keepRootClaim?: boolean; removeMeta?: boolean } = {}) {
  const file = resolveSessionBundlePath(agentId, options);
  await rm(file, { force: true });
  if (options.removeMeta ?? !options.keepRootClaim) {
    await rm(resolveSessionMetaPath(agentId, options), { force: true });
  }
  if (!options.keepRootClaim) {
    await rm(`${file}.root.json`, { force: true });
    const stem = path.basename(file, ".json");
    const convDir = path.join(path.dirname(file), "conv-state");
    for (const name of await readdir(convDir).catch(() => [])) {
      if (name.startsWith(`${stem}-`) && name.endsWith(".json")) {
        await rm(path.join(convDir, name), { force: true });
      }
    }
  }
}

export async function pruneStaleSessionBundles(
  maxAgeMs = 14 * 86400000,
  options: AgyHookOptions = {},
  activeAgentIds: Iterable<string> = [],
) {
  const { sessions } = paths(options);
  const cutoff = Date.now() - maxAgeMs;
  const protectedStems = new Set(
    Array.from(activeAgentIds, (id) => createHash("sha256").update(id).digest("hex")),
  );

  for (const name of await readdir(sessions).catch(() => [])) {
    const match = /^([a-f0-9]+)(\.meta|\.json\.root)?\.json$/.exec(name);
    if (!match || protectedStems.has(match[1]!)) continue;
    const base = path.join(sessions, match[1]!);
    const file = path.join(sessions, name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || info.mtimeMs >= cutoff) continue;
    const bundle = base + ".json";
    const meta = base + ".meta.json";
    if (file === bundle) {
      await rm(bundle, { force: true });
      await rm(meta, { force: true });
    } else if (file === meta) {
      await rm(meta, { force: true });
      const sibling = await stat(bundle).catch(() => null);
      if (sibling && sibling.mtimeMs >= cutoff) continue;
    } else if (await stat(bundle).catch(() => null) || await stat(meta).catch(() => null)) {
      continue;
    }
    await rm(bundle + ".root.json", { force: true });
  }

  const convDir = path.join(sessions, "conv-state");
  for (const name of await readdir(convDir).catch(() => [])) {
    const match = /^(?:([a-f0-9]+)-)?[a-f0-9]+\.json$/.exec(name);
    if (!match) continue;
    const stem = match[1];
    if (stem) {
      if (protectedStems.has(stem)) continue;
      const hasBundle = await stat(path.join(sessions, `${stem}.json`)).catch(() => null);
      const hasClaim = await stat(path.join(sessions, `${stem}.json.root.json`)).catch(() => null);
      const hasMeta = await stat(path.join(sessions, `${stem}.meta.json`)).catch(() => null);
      if (hasBundle || hasClaim || hasMeta) continue;
    }
    const file = path.join(convDir, name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || info.mtimeMs >= cutoff) continue;
    await rm(file, { force: true });
  }
}

import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  PARENT_AGENT_ID_LABEL,
  POLICY_OVERRIDES_METADATA_KEY,
  PluginAttachmentItemSchema,
} from "../shared/contracts.ts";
import {
  DEFAULT_AGENT_POLICIES_SETTINGS,
  DEFAULT_INDEPENDENT_REVIEW_POLICY,
  DEFAULT_MONITOR_DELEGATION_POLICY,
  DEFAULT_ROUTINE_CHORES_POLICY,
  DEFAULT_PSTACK_ROUTING_POLICY,
  POLICY_PRESETS,
  agentPoliciesSettingsSchema,
} from "../shared/settings.ts";
import {
  type HostAgentProfile,
  evaluatePolicies,
  extractPolicyDependencies,
  formatPolicyAttachmentItem,
  isDelegatedSubagent,
  isAntigravityProvider,
  matchesProvider,
  matchesWorkspacePatterns,
  mergeSettingsWithLocalOverrides,
  parseSessionOverrides,
  resolveProfileSlot,
} from "../server/engine.ts";
import {
  handleAgentOpenBefore,
  handleInspectEnvironment,
  handlePreviewPolicies,
} from "../server/handlers.ts";
import {
  EMPTY_LOCAL_HOST_OVERRIDES,
} from "../shared/settings.ts";
import {
  readLocalHostOverrides,
  writeLocalHostOverrides,
} from "../server/local-overrides.ts";
import {
  cycleDraftOverride,
  extractTemplateSlots,
  hasRuleLocalOverride,
  isRuleEffectiveForComposer,
  matchesProviderClientSide,
  mergeClientEffectiveSettings,
  readRuntimeStateFromMetadata,
  resolveRunningRuleDelivery,
} from "../client/overrides.ts";

const SAMPLE_PROFILES: HostAgentProfile[] = [
  {
    id: "prof_mac_01",
    name: "DeepSeek V4.1 Flash (Magpie / Claude Code)",
    provider: "claude",
    model: "auto/deepseek-v4.1-flash",
    modeId: "default",
    thinkingOptionId: null,
    options: null,
  },
  {
    id: "prof_linux_sol",
    name: "Sol",
    provider: "codex",
    model: "gpt-6.1-sol",
    modeId: "full-access",
    thinkingOptionId: "medium",
    featureValues: { fast_mode: true },
  },
];

test("default monitor delegation policy matches Antigravity root session and preserves invoke_subagent", () => {
  const result = evaluatePolicies(
    DEFAULT_AGENT_POLICIES_SETTINGS,
    {
      agentId: "agent_root_1",
      workspaceId: "ws_1",
      provider: "better-paseo-antigravity",
      cwd: "/Users/apple/dev_projects/afu-memory",
      isSubagent: false,
    },
    SAMPLE_PROFILES,
  );

  assert.equal(result.matchedCount, 1);
  assert.ok(result.injectedPrompt);
  assert.match(result.injectedPrompt, /<paseo-agent-policies count="1">/);
  assert.match(result.injectedPrompt, /invoke_subagent/);
  assert.match(result.injectedPrompt, /run_workflow/);
  assert.match(result.injectedPrompt, /create_agent/);
  assert.match(result.injectedPrompt, /end_turn/);
  assert.match(result.injectedPrompt, /50%–70%/);
  assert.match(result.injectedPrompt, /clock\.sleep/);
  assert.match(result.injectedPrompt, /超过初始 ETA/);
  assert.match(result.injectedPrompt, /在本回合守到终态/);
  assert.doesNotMatch(result.injectedPrompt, /notifyOnFinish/);
});

test("root-only guard prevents recursive injection into delegated Paseo subagents", () => {
  const labels = { [PARENT_AGENT_ID_LABEL]: "3c20f6dd-d0b4-44cc-a41b-49b5ecbfb91a" };
  assert.equal(isDelegatedSubagent(labels), true);
  assert.equal(isDelegatedSubagent({}), false);

  const subagentEval = evaluatePolicies(
    DEFAULT_AGENT_POLICIES_SETTINGS,
    {
      agentId: "agent_child_1",
      workspaceId: "ws_1",
      provider: "better-paseo-antigravity",
      cwd: "/Users/apple/dev_projects/afu-memory",
      isSubagent: isDelegatedSubagent(labels),
    },
    SAMPLE_PROFILES,
  );

  assert.equal(subagentEval.matchedCount, 0);
  assert.equal(subagentEval.injectedPrompt, null);
  assert.equal(subagentEval.items[0]?.reason, "role-mismatch");
});

test("provider scoping skips non-Antigravity providers unless overridden per session", () => {
  const codexEval = evaluatePolicies(
    DEFAULT_AGENT_POLICIES_SETTINGS,
    {
      agentId: "agent_codex",
      workspaceId: "ws_1",
      provider: "codex",
      cwd: "/home/hansong/projects/paseo-plugin",
      isSubagent: false,
    },
    SAMPLE_PROFILES,
  );
  assert.equal(codexEval.matchedCount, 0);
  assert.equal(codexEval.items[0]?.reason, "provider-mismatch");

  // Force-enable via composer session metadata override
  const overrides = parseSessionOverrides({
    [POLICY_OVERRIDES_METADATA_KEY]: {
      "delegate-long-monitors": "enable",
      invalid_entry: 123,
    },
  });
  assert.deepEqual(overrides, { "delegate-long-monitors": "enable" });

  const forcedEval = evaluatePolicies(
    DEFAULT_AGENT_POLICIES_SETTINGS,
    {
      agentId: "agent_codex",
      workspaceId: "ws_1",
      provider: "codex",
      cwd: "/home/hansong/projects/paseo-plugin",
      isSubagent: false,
      overrides,
    },
    SAMPLE_PROFILES,
  );
  assert.equal(forcedEval.matchedCount, 1);
  assert.equal(forcedEval.items[0]?.reason, "forced-on");
});

test("create_agent template embeds structured settings and prioritizes specific readiness warnings", () => {
  const profile = { ...SAMPLE_PROFILES[1]!, provider: "Pi", model: "Vendor/Model" };
  const slot = resolveProfileSlot({ id: profile.id, name: profile.name }, "backend", [profile], {
    "pi/vendor/model": { status: "unready", reason: "model offline" },
    "pi/vendor": { status: "unready", reason: "vendor offline" },
    pi: { status: "unready", reason: "base offline" },
  });
  const json = /参数模板：`(.+)`/.exec(slot.renderedText)?.[1];
  assert.ok(json);
  const call = JSON.parse(json);
  assert.equal(typeof call.settings, "object");
  assert.equal(call.settings.features.fast_mode, true);
  assert.equal(call.title, "<简短任务标题>");
  assert.equal(call.provider, "Pi/Vendor/Model");
  assert.equal("notifyOnFinish" in call, false);
  assert.match(slot.renderedText, /model offline/);
  assert.doesNotMatch(slot.renderedText, /vendor offline|base offline/);

  const conflictingWriteProfile = {
    ...profile,
    notes: "实现与合并：按票据或明确规格写代码、修审查问题、合并候选分支。",
  };
  const choreSlot = resolveProfileSlot(
    { id: conflictingWriteProfile.id, name: conflictingWriteProfile.name },
    "chore",
    [conflictingWriteProfile],
  );
  assert.doesNotMatch(choreSlot.renderedText, /角色说明：/);
  const backendSlot = resolveProfileSlot(
    { id: conflictingWriteProfile.id, name: conflictingWriteProfile.name },
    "backend",
    [conflictingWriteProfile],
  );
  assert.match(backendSlot.renderedText, /角色说明：实现与合并/);
});

test("server-side Profile resolution supports exact ID and cross-host Fleet Sync name fallback", () => {
  const boundByForeignHostId = agentPoliciesSettingsSchema.parse({
    enabled: true,
    language: "zh-CN",
    policies: [
      {
        ...DEFAULT_MONITOR_DELEGATION_POLICY,
        bindings: {
          profiles: {
            monitor: {
              id: "foreign_macos_profile_id_not_on_linux",
              name: "sol", // case-insensitive name match against prof_linux_sol ("Sol")
            },
          },
          vars: {
            delegated_scenes: "- Custom ODPS batch wait",
            extra_constraints: "- Read-only logs only",
          },
        },
      },
    ],
  });

  const result = evaluatePolicies(
    boundByForeignHostId,
    {
      agentId: "agent_root",
      workspaceId: "ws_1",
      provider: "antigravity",
      cwd: "/home/hansong/projects/afu-memory",
      isSubagent: false,
    },
    SAMPLE_PROFILES,
  );

  assert.equal(result.matchedCount, 1);
  assert.equal(result.items[0]?.resolvedProfiles.monitor?.status, "resolved");
  assert.equal(result.items[0]?.resolvedProfiles.monitor?.matchedName, "Sol");
  assert.equal(result.items[0]?.resolvedProfiles.monitor?.providerSpec, "codex/gpt-6.1-sol");
  assert.ok(result.injectedPrompt);
  assert.match(result.injectedPrompt, /"codex\/gpt-6\.1-sol"/);
  assert.match(result.injectedPrompt, /"modeId":"full-access"/);
  assert.match(result.injectedPrompt, /"thinkingOptionId":"medium"/);
  assert.match(result.injectedPrompt, /"fast_mode":true/);
  assert.match(result.injectedPrompt, /- Custom ODPS batch wait/);
});

test("workspace pattern matching handles substrings, globs, prefixes, and !exclusions", () => {
  assert.equal(matchesWorkspacePatterns([], "/any/path"), true);
  assert.equal(
    matchesWorkspacePatterns(["afu-memory"], "/Users/apple/dev_projects/afu-memory"),
    true,
  );
  assert.equal(
    matchesWorkspacePatterns(["afu-memory"], "/Users/apple/dev_projects/other-repo"),
    false,
  );
  assert.equal(
    matchesWorkspacePatterns(["*/video-*", "!*/video-archive*"], "/data/video-workbench"),
    true,
  );
  assert.equal(
    matchesWorkspacePatterns(["*/video-*", "!*/video-archive*"], "/data/video-archive-old"),
    false,
  );
  assert.equal(matchesProvider(["better-paseo-antigravity"], "better-paseo-antigravity/gemini-4"), true);
});

test("mid-session attachment item validates against Paseo PluginAttachmentItemSchema", () => {
  const item = formatPolicyAttachmentItem(
    DEFAULT_MONITOR_DELEGATION_POLICY,
    {
      agentId: "live_agent_1",
      workspaceId: "ws_1",
      provider: "better-paseo-antigravity",
      cwd: "/Users/apple/dev_projects/afu-memory",
      isSubagent: false,
    },
    SAMPLE_PROFILES,
  );

  const parsed = PluginAttachmentItemSchema.parse(item);
  assert.equal(parsed.id, "delegate-long-monitors");
  assert.equal(parsed.resourceType, "agent-policy");
  assert.match(parsed.text, /<paseo-policy-directive id="delegate-long-monitors"/);
});

test("handleAgentOpenBefore skips history/background opens and appends prompt for interactive root sessions", async t => {
  const cacheBaseDir = await mkdtemp(path.join(os.tmpdir(), "paseo-open-"));
  t.after(() => rm(cacheBaseDir, { recursive: true, force: true }));
  const mockSettings = {
    async read() {
      return {
        status: "ready" as const,
        revision: "rev1",
        values: DEFAULT_AGENT_POLICIES_SETTINGS,
      };
    },
    subscribe: () => () => {},
  };
  const mockContext = {
    signal: new AbortController().signal,
    paseo: {
      config: {
        async get() {
          return { config: { agentProfiles: SAMPLE_PROFILES } };
        },
      },
    },
  } as unknown as Parameters<typeof handleAgentOpenBefore>[1];

  const baseReq = {
    agentId: "agent_1",
    workspaceId: "ws_1",
    provider: "better-paseo-antigravity",
    cwd: "/home/hansong/projects/paseo-plugin",
    reason: "create" as const,
    purpose: "interactive" as const,
    title: "Test",
    background: false,
    labels: {},
    metadata: {},
    appendSystemPrompt: ["Existing prompt"],
    tools: [],
    env: {},
    mcpServers: {},
  };

  // History open -> untouched
  const historyRes = await handleAgentOpenBefore(
    { ...baseReq, purpose: "history" },
    mockContext,
    mockSettings,
    "/nonexistent/test-local-overrides.json",
  );
  assert.equal(historyRes, undefined);

  // Background open -> untouched
  const bgRes = await handleAgentOpenBefore(
    { ...baseReq, background: true },
    mockContext,
    mockSettings,
    "/nonexistent/test-local-overrides.json",
  );
  assert.equal(bgRes, undefined);

  // Interactive root open -> appends rendered policies while preserving existing entries
  const interactiveRes = await handleAgentOpenBefore(
    baseReq,
    mockContext,
    mockSettings,
    "/nonexistent/test-local-overrides.json",
    { cacheBaseDir, geminiConfigDir: path.join(cacheBaseDir, "config") },
  );
  assert.ok(interactiveRes);
  assert.equal(interactiveRes.appendSystemPrompt?.length, 2);
  assert.equal(interactiveRes.appendSystemPrompt?.[0], "Existing prompt");
  assert.match(interactiveRes.appendSystemPrompt?.[1] ?? "", /<paseo-agent-policies count="1">/);
});

test("client slot extraction and draft override cycling behave deterministically", () => {
  const slots = extractTemplateSlots(DEFAULT_MONITOR_DELEGATION_POLICY.template);
  assert.deepEqual(slots.profileSlots, ["monitor"]);
  assert.deepEqual(slots.varKeys, ["delegated_scenes", "extra_constraints"]);

  // Auto ON on Antigravity -> first tap mutes ("disable"), second tap restores auto (null)
  const firstTap = cycleDraftOverride(
    DEFAULT_MONITOR_DELEGATION_POLICY,
    undefined,
    "better-paseo-antigravity",
    true,
  );
  assert.equal(firstTap, "disable");
  const secondTap = cycleDraftOverride(
    DEFAULT_MONITOR_DELEGATION_POLICY,
    firstTap,
    "better-paseo-antigravity",
    true,
  );
  assert.equal(secondTap, null);

  // Auto OFF on Codex -> first tap forces ON ("enable"), second tap restores auto (null)
  const codexFirst = cycleDraftOverride(
    DEFAULT_MONITOR_DELEGATION_POLICY,
    undefined,
    "codex",
    true,
  );
  assert.equal(codexFirst, "enable");
  const codexSecond = cycleDraftOverride(
    DEFAULT_MONITOR_DELEGATION_POLICY,
    codexFirst,
    "codex",
    true,
  );
  assert.equal(codexSecond, null);
});

test("local host overrides persist cleanly, prune empty entries, and enforce 3-tier precedence (Session > Local > Shared)", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "paseo-policies-test-"));
  const localFile = path.join(tempDir, "agent-policies.local.json");

  try {
    // 1. Missing file returns empty overrides without throwing
    const initial = await readLocalHostOverrides(localFile);
    assert.deepEqual(initial.overrides, EMPTY_LOCAL_HOST_OVERRIDES);

    // 2. Shared baseline has unbound monitor profile; write a host-local override binding "Sol" and custom var
    const saved = await writeLocalHostOverrides(
      {
        version: 1,
        policies: {
          "delegate-long-monitors": {
            profiles: {
              monitor: { id: "prof_linux_sol", name: "Sol" },
            },
            vars: {
              delegated_scenes: "- Linux-only GPU H3 rendering monitor",
            },
          },
          "empty-rule-to-prune": {
            profiles: {},
            vars: {},
          },
        },
      },
      localFile,
    );

    assert.equal("empty-rule-to-prune" in saved.overrides.policies, false);
    assert.equal(hasRuleLocalOverride(saved.overrides, "delegate-long-monitors"), true);

    // 3. Server & client merges agree identically
    const serverMerged = mergeSettingsWithLocalOverrides(
      DEFAULT_AGENT_POLICIES_SETTINGS,
      saved.overrides,
    );
    const clientMerged = mergeClientEffectiveSettings(
      DEFAULT_AGENT_POLICIES_SETTINGS,
      saved.overrides,
    );
    assert.deepEqual(serverMerged, clientMerged);

    const mockSettings = {
      async read() {
        return {
          status: "ready" as const,
          revision: "rev1",
          values: DEFAULT_AGENT_POLICIES_SETTINGS,
        };
      },
      subscribe: () => () => {},
    };
    const mockContext = {
      paseo: {
        config: {
          async get() {
            return { config: { agentProfiles: SAMPLE_PROFILES } };
          },
        },
      },
    } as unknown as Parameters<typeof handlePreviewPolicies>[1];

    // 4. Preview with local overrides uses host-local Profile "Sol" and Linux-only var
    const withLocal = await handlePreviewPolicies(
      {
        provider: "better-paseo-antigravity",
        cwd: "/home/hansong/projects/video-workbench",
        workspaceId: null,
        agentId: "preview-1",
        isSubagent: false,
        ignoreLocalOverrides: false,
        overrides: {},
      },
      mockContext,
      mockSettings,
      localFile,
    );
    assert.equal(withLocal.matchedCount, 1);
    assert.match(withLocal.injectedPrompt ?? "", /"codex\/gpt-6\.1-sol"/);
    assert.match(withLocal.injectedPrompt ?? "", /Linux-only GPU H3 rendering monitor/);

    // 5. Preview with ignoreLocalOverrides=true shows the shared baseline (unbound profile)
    const sharedOnly = await handlePreviewPolicies(
      {
        provider: "better-paseo-antigravity",
        cwd: "/home/hansong/projects/video-workbench",
        workspaceId: null,
        agentId: "preview-1",
        isSubagent: false,
        ignoreLocalOverrides: true,
        overrides: {},
      },
      mockContext,
      mockSettings,
      localFile,
    );
    assert.equal(sharedOnly.matchedCount, 1);
    assert.doesNotMatch(sharedOnly.injectedPrompt ?? "", /"codex\/gpt-6\.1-sol"/);
    assert.equal(sharedOnly.items[0]?.resolvedProfiles.monitor?.status, "unbound");

    // 6. Session Composer override ("disable") still wins over Local Host Override ("enabled: true")
    await writeLocalHostOverrides(
      {
        version: 1,
        enabled: true,
        policies: {
          "delegate-long-monitors": {
            enabled: true,
            profiles: { monitor: { id: "prof_linux_sol", name: "Sol" } },
            vars: {},
          },
        },
      },
      localFile,
    );

    const mutedInSession = await handlePreviewPolicies(
      {
        provider: "better-paseo-antigravity",
        cwd: "/home/hansong/projects/video-workbench",
        workspaceId: null,
        agentId: "preview-1",
        isSubagent: false,
        ignoreLocalOverrides: false,
        overrides: { "delegate-long-monitors": "disable" },
      },
      mockContext,
      mockSettings,
      localFile,
    );
    assert.equal(mutedInSession.matchedCount, 0);
    assert.equal(mutedInSession.items[0]?.reason, "forced-off");

    // 7. Clearing all local overrides removes the local file cleanly from disk
    await writeLocalHostOverrides(EMPTY_LOCAL_HOST_OVERRIDES, localFile);
    await assert.rejects(() => access(localFile));
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("profile pre-expansion includes normalized notes when present and omits when empty", () => {
  const longNote = `${"A".repeat(450)} tail`;
  const profilesWithNotes: HostAgentProfile[] = [
    {
      id: "prof_reviewer",
      name: "Astra",
      provider: "codex",
      model: "gpt-6.2-astra",
      modeId: "full-access",
      thinkingOptionId: "medium",
      notes: "  只读审查与根因诊断。\n  成本高，不做日常实现。 ",
    },
    {
      id: "prof_long_note",
      name: "VerboseProfile",
      provider: "claude",
      model: "codex/gpt-6.2-sol",
      notes: longNote,
    },
    {
      id: "prof_no_note",
      name: "Sol-cc",
      provider: "claude",
      model: "codex/gpt-6.2-sol",
      modeId: "bypassPermissions",
      notes: "   ",
    },
  ];

  const multiPolicySettings = agentPoliciesSettingsSchema.parse({
    enabled: true,
    language: "zh-CN",
    policies: [
      {
        ...DEFAULT_MONITOR_DELEGATION_POLICY,
        bindings: {
          ...DEFAULT_MONITOR_DELEGATION_POLICY.bindings,
          profiles: { monitor: { id: "prof_no_note", name: "Sol-cc" } },
        },
      },
      {
        ...DEFAULT_ROUTINE_CHORES_POLICY,
        bindings: {
          ...DEFAULT_ROUTINE_CHORES_POLICY.bindings,
          profiles: { chore: { id: "prof_long_note", name: "VerboseProfile" } },
        },
      },
      {
        ...DEFAULT_INDEPENDENT_REVIEW_POLICY,
        bindings: {
          ...DEFAULT_INDEPENDENT_REVIEW_POLICY.bindings,
          profiles: { reviewer: { id: "prof_reviewer", name: "Astra" } },
        },
      },
    ],
  });

  const evaluated = evaluatePolicies(
    multiPolicySettings,
    {
      agentId: "agent_root_multi",
      workspaceId: "ws_1",
      provider: "better-paseo-antigravity",
      cwd: "/home/hansong/projects/paseo-plugin",
      isSubagent: false,
    },
    profilesWithNotes,
  );

  assert.equal(evaluated.matchedCount, 3);
  assert.deepEqual(
    evaluated.items.map((i) => i.id),
    ["delegate-long-monitors", "delegate-routine-chores", "delegate-independent-review"],
  );
  // Empty/whitespace notes omitted on monitor slot
  assert.doesNotMatch(evaluated.items[0]?.renderedBody ?? "", /角色说明：/);
  // Long notes capped cleanly with ellipsis on chore slot
  assert.match(evaluated.items[1]?.renderedBody ?? "", /角色说明：A+…/);
  assert.doesNotMatch(evaluated.items[1]?.renderedBody ?? "", /tail/);
  // Multi-line notes collapsed into single compact line on reviewer slot
  assert.match(
    evaluated.items[2]?.renderedBody ?? "",
    /角色说明：只读审查与根因诊断。 成本高，不做日常实现。/,
  );

  // Verify preset slots match declarations
  assert.equal(POLICY_PRESETS.length, 5);
  assert.equal(POLICY_PRESETS[4]?.defaultRule, DEFAULT_PSTACK_ROUTING_POLICY);
  const choreSlots = extractTemplateSlots(DEFAULT_ROUTINE_CHORES_POLICY.template);
  assert.deepEqual(choreSlots.profileSlots, ["chore"]);
  assert.deepEqual(choreSlots.varKeys, ["chore_scenes", "chore_constraints"]);

  const reviewSlots = extractTemplateSlots(DEFAULT_INDEPENDENT_REVIEW_POLICY.template);
  assert.deepEqual(reviewSlots.profileSlots, ["reviewer"]);
  assert.deepEqual(reviewSlots.varKeys, ["review_triggers", "review_constraints"]);
});

test("delivery defaults to startup; on-demand eligibility follows scope and Composer overrides", () => {
  assert.equal(isAntigravityProvider(" Better-Paseo-ANTIGRAVITY-custom/model "), true);
  assert.equal(isAntigravityProvider("codex/antigravity"), false);
  const settings = agentPoliciesSettingsSchema.parse({ policies: [
    { id: "legacy", name: "Old", template: "startup" },
    { ...DEFAULT_PSTACK_ROUTING_POLICY, enabled: true, scope: {} },
    { id: "empty", name: "Empty", delivery: { mode: "on-demand" }, template: "unused" },
  ] });
  const context = { agentId: "a", workspaceId: null, provider: "antigravity", cwd: "/", isSubagent: false };
  const result = evaluatePolicies(settings, context, []);
  assert.equal(result.matchedCount, 1);
  assert.equal(result.onDemandCount, 1);
  assert.match(result.injectedPrompt!, /startup/);
  assert.doesNotMatch(result.injectedPrompt!, /pstack/);
  assert.match(result.onDemandPrompt!, /pstack-paseo-routing/);
  assert.deepEqual(result.items.map(item => [item.reason, item.effectiveDelivery]), [
    ["matched", "always"], ["empty-triggers", null], ["matched-on-demand", "on-demand"],
  ]);
  const disabled = evaluatePolicies(settings, { ...context, agyHookAvailable: false }, []);
  assert.equal(disabled.onDemandPrompt, null);
  assert.equal(disabled.items[2]?.reason, "hook-disabled");
  assert.match(disabled.injectedPrompt!, /startup/);
  const unsupported = evaluatePolicies(settings, { ...context, provider: "codex" }, []);
  assert.equal(unsupported.onDemandPrompt, null);
  assert.equal(unsupported.items[2]?.reason, "hook-unsupported-provider");
  assert.equal(unsupported.items[2]?.renderedBody, null);
  assert.deepEqual(unsupported.items[2]?.resolvedProfiles, {});
  const forced = evaluatePolicies({ ...settings, enabled: false }, {
    ...context, provider: "codex", overrides: { legacy: "disable", "pstack-paseo-routing": "enable" },
  }, []);
  assert.deepEqual(forced.items.map(item => [item.reason, item.effectiveDelivery]), [
    ["forced-off", null], ["master-disabled", null], ["forced-on", "always"],
  ]);
  assert.equal(forced.onDemandCount, 0);
  assert.match(forced.injectedPrompt!, /pstack-paseo-routing/);
});

test("provider matching supports better-paseo-antigravity-custom, wildcards, and composer active-session parity", () => {
  // Default preset includes better-paseo-antigravity-custom
  assert.equal(
    matchesProvider(DEFAULT_MONITOR_DELEGATION_POLICY.scope.providers, "better-paseo-antigravity-custom/gemini-4-neon"),
    true,
  );
  assert.equal(
    matchesProviderClientSide(DEFAULT_MONITOR_DELEGATION_POLICY.scope.providers, "better-paseo-antigravity-custom"),
    true,
  );

  // Wildcard matching on both server and client
  assert.equal(matchesProvider(["better-paseo-*"], "better-paseo-antigravity-custom/gemini-4"), true);
  assert.equal(matchesProviderClientSide(["better-paseo-*"], "better-paseo-antigravity-custom"), true);
  assert.equal(matchesProvider(["better-paseo-*"], "codex/gpt-6.2-sol"), false);
  assert.equal(matchesProviderClientSide(["better-paseo-*"], "codex"), false);

  // Composer effective evaluation mirrors auto-injection, on-demand hook delivery, and session overrides
  assert.deepEqual(
    isRuleEffectiveForComposer(DEFAULT_MONITOR_DELEGATION_POLICY, undefined, "better-paseo-antigravity", true),
    { autoOn: true, effectiveOn: true, autoDelivery: "always", effectiveDelivery: "always" },
  );
  assert.deepEqual(
    isRuleEffectiveForComposer(DEFAULT_MONITOR_DELEGATION_POLICY, "disable", "better-paseo-antigravity", true),
    { autoOn: true, effectiveOn: false, autoDelivery: "always", effectiveDelivery: null },
  );
  assert.deepEqual(
    isRuleEffectiveForComposer(DEFAULT_MONITOR_DELEGATION_POLICY, "enable", "codex", true),
    { autoOn: false, effectiveOn: true, autoDelivery: null, effectiveDelivery: "always" },
  );

  const enabledPstack = { ...DEFAULT_PSTACK_ROUTING_POLICY, enabled: true };
  assert.deepEqual(
    isRuleEffectiveForComposer(enabledPstack, undefined, "better-paseo-antigravity", true),
    { autoOn: true, effectiveOn: true, autoDelivery: "on-demand", effectiveDelivery: "on-demand" },
  );
  // When Antigravity hook is removed or disabled on host (agyHookAvailable=false), Composer reports inactive unless forced-on
  assert.deepEqual(
    isRuleEffectiveForComposer(enabledPstack, undefined, "better-paseo-antigravity", true, false),
    { autoOn: false, effectiveOn: false, autoDelivery: null, effectiveDelivery: null },
  );
  assert.deepEqual(
    isRuleEffectiveForComposer(enabledPstack, "enable", "better-paseo-antigravity", true, false),
    { autoOn: false, effectiveOn: true, autoDelivery: null, effectiveDelivery: "always" },
  );
  assert.equal(
    cycleDraftOverride(enabledPstack, undefined, "better-paseo-antigravity", true, false),
    "enable",
  );
  assert.equal(
    cycleDraftOverride(enabledPstack, "enable", "better-paseo-antigravity", true, false),
    null,
  );
  assert.deepEqual(
    isRuleEffectiveForComposer({ ...enabledPstack, scope: { ...enabledPstack.scope, providers: ["*"] } }, undefined, "codex", true),
    { autoOn: false, effectiveOn: false, autoDelivery: null, effectiveDelivery: null },
  );
  // Draft cycling for on-demand rule: auto on-demand -> forced startup ("enable") -> muted ("disable") -> auto (null)
  const step1 = cycleDraftOverride(enabledPstack, undefined, "better-paseo-antigravity", true);
  assert.equal(step1, "enable");
  const step2 = cycleDraftOverride(enabledPstack, step1, "better-paseo-antigravity", true);
  assert.equal(step2, "disable");
  const step3 = cycleDraftOverride(enabledPstack, step2, "better-paseo-antigravity", true);
  assert.equal(step3, null);

  // Running session Composer resolves server-recorded runtime state (workspace filters, subagents-only, hookLoadedAtOpen)
  const wsFilteredRule = {
    ...enabledPstack,
    id: "ws-filtered",
    scope: { ...enabledPstack.scope, workspacePatterns: ["/other"] },
  };
  const subagentRule = {
    ...enabledPstack,
    id: "subagent-rule",
    scope: { ...enabledPstack.scope, agentRole: "subagents-only" as const },
  };
  const runtimeMeta = readRuntimeStateFromMetadata({
    "paseo-agent-policies.runtime-state": {
      alwaysIds: ["delegate-long-monitors"],
      onDemandIds: ["subagent-rule"],
    },
  });
  assert.deepEqual(
    resolveRunningRuleDelivery(wsFilteredRule, runtimeMeta, undefined, "better-paseo-antigravity", true, true),
    { effectiveOn: false, effectiveDelivery: null },
  );
  assert.deepEqual(
    resolveRunningRuleDelivery(subagentRule, runtimeMeta, undefined, "better-paseo-antigravity", true, true),
    { effectiveOn: true, effectiveDelivery: "on-demand" },
  );
  // If hook is subsequently removed (agyHookReady=false), running session stops reporting on-demand
  assert.deepEqual(
    resolveRunningRuleDelivery(subagentRule, runtimeMeta, undefined, "better-paseo-antigravity", true, false),
    { effectiveOn: false, effectiveDelivery: null },
  );
  // Legacy fallback (no runtimeMeta): workspace-filtered rules do not falsely report active
  assert.deepEqual(
    resolveRunningRuleDelivery(wsFilteredRule, null, undefined, "better-paseo-antigravity", true, true),
    { effectiveOn: false, effectiveDelivery: null },
  );
});

test("extractPolicyDependencies and handleInspectEnvironment detect missing and present plugins/skills", async () => {
  const rule = {
    ...DEFAULT_PSTACK_ROUTING_POLICY,
    enabled: true,
    delivery: {
      mode: "on-demand" as const,
      filePatterns: [
        "*/plugins/pstack/skills/poteto-mode/*",
        "*/plugins/pstack/skills/arena/*",
        "*/skills/code-review/*",
        "!*/skills/ignored-skill/*",
      ],
      promptPatterns: [],
    },
  };

  assert.deepEqual(extractPolicyDependencies(rule), [
    { kind: "agy-plugin", name: "pstack" },
    { kind: "agent-skill", name: "code-review" },
  ]);

  const tempHome = await mkdtemp(path.join(os.tmpdir(), "paseo-policies-deps-"));
  try {
    const mockSettings = {
      read: async () => ({
        status: "ready" as const,
        revision: "rev-1",
        values: {
          enabled: true,
          language: "auto" as const,
          policies: [rule],
        },
      }),
      subscribe: () => () => {},
    } as unknown as Parameters<typeof handleInspectEnvironment>[2];

    const mockContext = {
      paseo: {
        profiles: { list: async () => [] },
        providers: { snapshot: async () => ({ entries: [] }) },
      },
    } as unknown as Parameters<typeof handleInspectEnvironment>[1];

    const missing = await handleInspectEnvironment({}, mockContext, mockSettings, path.join(tempHome, "local.json"), tempHome);
    assert.deepEqual(
      missing.policyDependencies?.map((d) => ({ kind: d.kind, name: d.name, installed: d.installed })),
      [
        { kind: "agy-plugin", name: "pstack", installed: false },
        { kind: "agent-skill", name: "code-review", installed: false },
      ],
    );

    await mkdir(path.join(tempHome, ".gemini", "config", "plugins", "pstack"), { recursive: true });
    await mkdir(path.join(tempHome, ".agents", "skills", "code-review"), { recursive: true });

    const present = await handleInspectEnvironment({}, mockContext, mockSettings, path.join(tempHome, "local.json"), tempHome);
    assert.deepEqual(
      present.policyDependencies?.map((d) => ({ kind: d.kind, name: d.name, installed: d.installed })),
      [
        { kind: "agy-plugin", name: "pstack", installed: true },
        { kind: "agent-skill", name: "code-review", installed: true },
      ],
    );
  } finally {
    await rm(tempHome, { recursive: true, force: true });
  }
});

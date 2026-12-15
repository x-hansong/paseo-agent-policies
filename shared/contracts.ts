import {
  PluginAttachmentItemSchema,
  PluginAttachmentSearchPayloadSchema,
  defineRpc,
} from "@getpaseo/plugin";
import { z } from "zod";
import { localHostOverridesSchema } from "./settings.ts";

export const AGY_SESSION_BUNDLE_ENV_VAR = "PASEO_AGENT_POLICIES_SESSION_FILE";

export const agyHookStatusSchema = z.object({
  installed: z.boolean(),
  enabledInAgyConfig: z.boolean(),
  ready: z.boolean(),
  autoInstallEffective: z.boolean(),
  geminiConfigExists: z.boolean(),
  pluginDir: z.string(),
  version: z.string().nullable(),
});
export type AgyHookStatus = z.output<typeof agyHookStatusSchema>;

export const inspectAgyHookRpc = defineRpc({
  name: "policies.inspect-agy-hook",
  input: z.object({}),
  output: agyHookStatusSchema,
});

export const syncAgyHookRpc = defineRpc({
  name: "policies.sync-agy-hook",
  input: z.object({ action: z.enum(["install", "remove"]) }),
  output: agyHookStatusSchema,
});

/** Stored on `agent.metadata[POLICY_OVERRIDES_METADATA_KEY]` as `Record<policyId, "enable" | "disable">`. */
export const POLICY_OVERRIDES_METADATA_KEY = "paseo-agent-policies.overrides";

/** Server-recorded effective delivery state on `agent.metadata[POLICY_RUNTIME_STATE_METADATA_KEY]`. */
export const POLICY_RUNTIME_STATE_METADATA_KEY = "paseo-agent-policies.runtime-state";

export const sessionPolicyRuntimeStateSchema = z.object({
  alwaysIds: z.array(z.string()),
  onDemandIds: z.array(z.string()),
});
export type SessionPolicyRuntimeState = z.output<typeof sessionPolicyRuntimeStateSchema>;

/** Paseo built-in label marking delegated child subagents. */
export const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

/** Attachment source ID registered with `client.addAttachmentSource`. */
export const POLICY_ATTACHMENT_SOURCE_ID = "agent-policies";

export const sessionPolicyOverrideSchema = z.enum(["enable", "disable"]);
export type SessionPolicyOverride = z.output<typeof sessionPolicyOverrideSchema>;

export const sessionPolicyOverridesMapSchema = z.record(
  z.string().min(1).max(80),
  sessionPolicyOverrideSchema,
);
export type SessionPolicyOverridesMap = z.output<typeof sessionPolicyOverridesMapSchema>;

export const hostProfileSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  modeId: z.string().nullable(),
  thinkingOptionId: z.string().nullable(),
  notes: z.string().nullable(),
});
export type HostProfileSummary = z.output<typeof hostProfileSummarySchema>;

export const hostProviderSummarySchema = z.object({
  provider: z.string(),
  label: z.string(),
  enabled: z.boolean(),
  status: z.string(),
});
export type HostProviderSummary = z.output<typeof hostProviderSummarySchema>;

export const policyDependencyCheckSchema = z.object({
  policyId: z.string(),
  policyName: z.string(),
  kind: z.enum(["agy-plugin", "agent-skill"]),
  name: z.string(),
  installed: z.boolean(),
  expectedPath: z.string(),
});
export type PolicyDependencyCheck = z.output<typeof policyDependencyCheckSchema>;

export const inspectEnvironmentRpc = defineRpc({
  name: "policies.inspect-environment",
  input: z.object({
    cwd: z.string().optional(),
  }),
  output: z.object({
    profiles: z.array(hostProfileSummarySchema),
    providers: z.array(hostProviderSummarySchema),
    policyDependencies: z.array(policyDependencyCheckSchema).optional(),
  }),
});

export const policyEvaluationItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  priority: z.number().int(),
  matched: z.boolean(),
  reason: z.enum([
    "matched",
    "matched-on-demand",
    "empty-triggers",
    "hook-unsupported-provider",
    "hook-disabled",
    "forced-on",
    "master-disabled",
    "policy-disabled",
    "forced-off",
    "role-mismatch",
    "provider-mismatch",
    "workspace-mismatch",
  ]),
  effectiveDelivery: z.enum(["always", "on-demand"]).nullable(),
  renderedBody: z.string().nullable(),
  resolvedProfiles: z.record(
    z.string(),
    z.object({
      status: z.enum(["resolved", "unbound", "missing"]),
      matchedName: z.string().nullable(),
      providerSpec: z.string().nullable(),
    }),
  ),
});
export type PolicyEvaluationItem = z.output<typeof policyEvaluationItemSchema>;

export const previewPoliciesRpc = defineRpc({
  name: "policies.preview",
  input: z.object({
    provider: z.string().default("better-paseo-antigravity"),
    cwd: z.string().default(""),
    workspaceId: z.string().nullable().default(null),
    agentId: z.string().default("preview-agent"),
    isSubagent: z.boolean().default(false),
    ignoreLocalOverrides: z.boolean().default(false),
    overrides: sessionPolicyOverridesMapSchema.default({}),
  }),
  output: z.object({
    injectedPrompt: z.string().nullable(),
    matchedCount: z.number().int(),
    onDemandPrompt: z.string().nullable(),
    onDemandCount: z.number().int(),
    items: z.array(policyEvaluationItemSchema),
  }),
});

export const localOverridesSnapshotSchema = z.object({
  hostname: z.string(),
  filePath: z.string(),
  overrides: localHostOverridesSchema,
});
export type LocalOverridesSnapshot = z.output<typeof localOverridesSnapshotSchema>;

export const readLocalOverridesRpc = defineRpc({
  name: "policies.read-local-overrides",
  input: z.object({}),
  output: localOverridesSnapshotSchema,
});

export const writeLocalOverridesRpc = defineRpc({
  name: "policies.write-local-overrides",
  input: z.object({
    overrides: localHostOverridesSchema,
  }),
  output: localOverridesSnapshotSchema,
});

export const searchPolicyAttachmentsRpc = defineRpc({
  name: "policies.search-attachments",
  input: z.object({
    query: z.string().default(""),
  }),
  output: PluginAttachmentSearchPayloadSchema,
});

export const renderPolicyAttachmentRpc = defineRpc({
  name: "policies.render-attachment",
  input: z.object({
    policyId: z.string().min(1).max(80),
    provider: z.string().optional(),
    cwd: z.string().optional(),
    workspaceId: z.string().nullable().optional(),
    agentId: z.string().optional(),
  }),
  output: z.object({
    item: PluginAttachmentItemSchema,
  }),
});

export { PluginAttachmentItemSchema };

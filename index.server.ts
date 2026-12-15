import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  inspectAgyHookRpc,
  syncAgyHookRpc,
  inspectEnvironmentRpc,
  previewPoliciesRpc,
  readLocalOverridesRpc,
  renderPolicyAttachmentRpc,
  searchPolicyAttachmentsRpc,
  writeLocalOverridesRpc,
} from "./shared/contracts";
import { agentPoliciesSettings } from "./shared/settings";
import {
  ActiveSessions,
  refreshActiveSessionBundles,
  handleInspectAgyHook,
  handleSyncAgyHook,
  handleAgentOpenBefore,
  handleInspectEnvironment,
  handlePreviewPolicies,
  handleReadLocalOverrides,
  handleRenderPolicyAttachment,
  handleSearchPolicyAttachments,
  handleWriteLocalOverrides,
} from "./server/handlers";

import {
  ensureAgyHookInstalled,
  pruneStaleSessionBundles,
  removeSessionOnDemandBundle,
} from "./server/agy-hook";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(agentPoliciesSettings);
  const sessions = new ActiveSessions();
  const logError = (error: unknown) => console.error("[paseo-agent-policies]", error);

  // Keep refreshes, archive and manual removal ordered with launch-time writes.
  let pending = Promise.resolve();
  function enqueue<T>(task: () => Promise<T>) {
    const result = pending.then(task);
    pending = result.then(() => {}, logError);
    return result;
  }

  void pruneStaleSessionBundles().catch(logError);
  void enqueue(async () => {
    const status = await handleInspectAgyHook({});
    if (status.geminiConfigExists && status.autoInstallEffective) await ensureAgyHookInstalled();
  });
  const unsubscribe = settings.subscribe(() =>
    enqueue(() => refreshActiveSessionBundles(sessions, settings)),
  );
  server.handle(inspectAgyHookRpc, input => handleInspectAgyHook(input));
  server.handle(syncAgyHookRpc, input => enqueue(() => handleSyncAgyHook(input)));

  server.handle(inspectEnvironmentRpc, (input, context) =>
    handleInspectEnvironment(input, context),
  );
  server.handle(readLocalOverridesRpc, (input) => handleReadLocalOverrides(input));
  server.handle(writeLocalOverridesRpc, input =>
    enqueue(() => handleWriteLocalOverrides(input, undefined, undefined, sessions, settings)),
  );
  server.handle(previewPoliciesRpc, (input, context) =>
    handlePreviewPolicies(input, context, settings),
  );
  server.handle(searchPolicyAttachmentsRpc, (input, context) =>
    handleSearchPolicyAttachments(input, context, settings),
  );
  server.handle(renderPolicyAttachmentRpc, (input, context) =>
    handleRenderPolicyAttachment(input, context, settings),
  );

  const removeOpenHook = server.addHook("agent.open.before", async ({ request }, context) =>
    enqueue(() => handleAgentOpenBefore(request, context, settings, undefined, undefined, sessions)),
  );
  const removeArchiveHook = server.addHook("agent.archive.after", async ({ agent }) =>
    enqueue(async () => {
      sessions.contexts.delete(agent.id);
      await removeSessionOnDemandBundle(agent.id);
    }),
  );

  return () => {
    unsubscribe();
    removeOpenHook();
    removeArchiveHook();
  };
}

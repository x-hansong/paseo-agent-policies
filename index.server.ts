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
  ensureHydrated,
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

  const prune = () => {
    void enqueue(async () => {
      await ensureHydrated(sessions);
      await pruneStaleSessionBundles(undefined, undefined, sessions.protectedAgentIds());
    });
  };
  prune();
  const pruneTimer = setInterval(prune, 12 * 3600 * 1000);
  pruneTimer.unref?.();
  void enqueue(async () => {
    const status = await handleInspectAgyHook({});
    if (status.geminiConfigExists && status.enabledInAgyConfig && status.autoInstallEffective) await ensureAgyHookInstalled();
  });
  const unsubscribe = settings.subscribe(() =>
    enqueue(() => refreshActiveSessionBundles(sessions, settings)),
  );
  server.handle(inspectAgyHookRpc, input => handleInspectAgyHook(input));
  server.handle(syncAgyHookRpc, (input, context) => enqueue(async () => {
    sessions.paseo = context.paseo;
    const status = await handleSyncAgyHook(input);
    await refreshActiveSessionBundles(sessions, settings);
    return status;
  }));

  server.handle(inspectEnvironmentRpc, (input, context) => {
    sessions.paseo = context.paseo;
    return handleInspectEnvironment(input, context);
  });
  server.handle(readLocalOverridesRpc, (input) => handleReadLocalOverrides(input));
  server.handle(writeLocalOverridesRpc, (input, context) =>
    enqueue(() => {
      sessions.paseo = context.paseo;
      return handleWriteLocalOverrides(input, undefined, undefined, sessions, settings);
    }),
  );
  server.handle(previewPoliciesRpc, (input, context) => {
    sessions.paseo = context.paseo;
    return handlePreviewPolicies(input, context, settings);
  });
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
      sessions.legacyAgentIds.delete(agent.id);
      await removeSessionOnDemandBundle(agent.id);
    }),
  );

  return () => {
    clearInterval(pruneTimer);
    unsubscribe();
    removeOpenHook();
    removeArchiveHook();
  };
}

import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  inspectEnvironmentRpc,
  previewPoliciesRpc,
  readLocalOverridesRpc,
  renderPolicyAttachmentRpc,
  searchPolicyAttachmentsRpc,
  writeLocalOverridesRpc,
} from "./shared/contracts";
import { agentPoliciesSettings } from "./shared/settings";
import {
  handleAgentOpenBefore,
  handleInspectEnvironment,
  handlePreviewPolicies,
  handleReadLocalOverrides,
  handleRenderPolicyAttachment,
  handleSearchPolicyAttachments,
  handleWriteLocalOverrides,
} from "./server/handlers";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(agentPoliciesSettings);

  server.handle(inspectEnvironmentRpc, (input, context) =>
    handleInspectEnvironment(input, context),
  );
  server.handle(readLocalOverridesRpc, (input) => handleReadLocalOverrides(input));
  server.handle(writeLocalOverridesRpc, (input) => handleWriteLocalOverrides(input));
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
    handleAgentOpenBefore(request, context, settings),
  );

  return () => {
    removeOpenHook();
  };
}

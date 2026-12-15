import { defineAttachmentSource } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createComposerPoliciesControl } from "./client/composer-control";
import { agentPoliciesMessages } from "./client/i18n";
import {
  AgentPoliciesStudioScreen,
  createAgentPoliciesSettingsScreen,
} from "./client/policy-studio";
import {
  POLICY_ATTACHMENT_SOURCE_ID,
  renderPolicyAttachmentRpc,
  searchPolicyAttachmentsRpc,
} from "./shared/contracts";

const policyAttachmentSource = defineAttachmentSource({
  id: POLICY_ATTACHMENT_SOURCE_ID,
  title: agentPoliciesMessages.message("attachmentTitle"),
  icon: "ShieldCheck",
  pickerTitle: agentPoliciesMessages.message("attachmentPickerTitle"),
  searchPlaceholder: agentPoliciesMessages.message("attachmentSearchPlaceholder"),
  search: searchPolicyAttachmentsRpc,
});

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];

  cleanups.push(
    client.addSettingsScreen({
      id: "agent-policies-settings",
      title: agentPoliciesMessages.message("pluginTitle"),
      icon: "ShieldCheck",
      Component: createAgentPoliciesSettingsScreen((input) => client.openScreen(input)),
    }),
  );

  cleanups.push(
    client.addScreen({
      id: "policies",
      title: agentPoliciesMessages.message("pluginTitle"),
      Component: AgentPoliciesStudioScreen,
    }),
  );

  cleanups.push(client.addAttachmentSource(policyAttachmentSource));

  cleanups.push(
    client.addComposerItem({
      id: "agent-policies-control",
      Component: createComposerPoliciesControl((input) => client.openScreen(input)),
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-agent-policies-global",
      title: agentPoliciesMessages.message("commandOpenGlobal"),
      icon: "ShieldCheck",
      keywords: ["policy", "policies", "prompt", "delegate", "profile", "策略", "注入", "委托"],
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: "policies" });
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-agent-policies-agent",
      title: agentPoliciesMessages.message("commandOpenAgent"),
      icon: "ShieldCheck",
      keywords: ["policy", "policies", "prompt", "delegate", "profile", "策略", "注入", "委托"],
      context: "agent",
      onSelect({ agent, openScreen }) {
        openScreen({
          screenId: "policies",
          params: {
            provider: agent.provider,
            cwd: agent.cwd,
          },
        });
      },
    }),
  );

  cleanups.push(
    client.addSlashCommand({
      name: "policies",
      description: agentPoliciesMessages.message("slashDescription"),
      argumentHint: "[policy-id]",
      context: "agent",
      async onSubmit({ args, agent, workspace, rpc, composers, openScreen }) {
        const trimmed = args.trim();
        if (!trimmed) {
          openScreen({
            screenId: "policies",
            params: {
              provider: agent.provider,
              cwd: agent.cwd,
            },
          });
          return;
        }

        const rendered = await rpc(renderPolicyAttachmentRpc, {
          policyId: trimmed,
          provider: agent.provider,
          cwd: agent.cwd,
          workspaceId: workspace.id,
          agentId: agent.id,
        });

        const targetComposer = composers({ agentId: agent.id })[0];
        if (!targetComposer) {
          openScreen({
            screenId: "policies",
            params: {
              provider: agent.provider,
              cwd: agent.cwd,
            },
          });
          return;
        }

        targetComposer.addAttachment({
          sourceId: POLICY_ATTACHMENT_SOURCE_ID,
          item: rendered.item,
        });
        await targetComposer.focus().catch(() => {});
      },
    }),
  );

  return () => {
    for (const remove of cleanups) {
      remove();
    }
  };
}

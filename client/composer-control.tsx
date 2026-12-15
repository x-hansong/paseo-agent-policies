import {
  type PluginOpenScreenInput,
  useComposer,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import { Combobox, type ComboboxItem, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import {
  POLICY_ATTACHMENT_SOURCE_ID,
  POLICY_OVERRIDES_METADATA_KEY,
  inspectAgyHookRpc,
  readLocalOverridesRpc,
  renderPolicyAttachmentRpc,
} from "../shared/contracts";
import {
  DEFAULT_AGENT_POLICIES_SETTINGS,
  type PolicyRule,
  agentPoliciesSettings,
} from "../shared/settings";
import { usePoliciesI18n } from "./i18n";
import {
  cycleDraftOverride,
  isRuleEffectiveForComposer,
  mergeClientEffectiveSettings,
  readOverridesFromMetadata,
  readRuntimeStateFromMetadata,
  resolveRunningRuleDelivery,
  summarizeScopeLabel,
} from "./overrides";

interface PolicyComboItem extends ComboboxItem {
  kind: "policy" | "reset-overrides" | "open-studio";
  policyId?: string;
}

export function createComposerPoliciesControl(
  openScreen: (input: PluginOpenScreenInput) => void,
) {
  return function ComposerPoliciesControl() {
    const composer = useComposer();
    const settingsState = useSettings(agentPoliciesSettings);
    const readLocalOverrides = useRpc(readLocalOverridesRpc);
    const inspectAgyHook = useRpc(inspectAgyHookRpc);
    const renderAttachment = useRpc(renderPolicyAttachmentRpc);
    const toast = useToast();
    const { t } = usePoliciesI18n();

    const localQuery = useQuery({
      queryKey: ["paseo-agent-policies", "local-overrides"],
      queryFn: () => readLocalOverrides({}),
    });

    const agyHookQuery = useQuery({
      queryKey: ["paseo-agent-policies", "agy-hook"],
      queryFn: () => inspectAgyHook({}),
    });

    const agyHookAvailableForDraft = agyHookQuery.data
      ? agyHookQuery.data.enabledInAgyConfig &&
        (agyHookQuery.data.installed || agyHookQuery.data.autoInstallEffective)
      : localQuery.data?.overrides.agyHookAutoInstall !== false;
    const agyHookReadyNow = agyHookQuery.data ? agyHookQuery.data.ready : false;

    const sharedSettings =
      settingsState.status === "ready"
        ? settingsState.values
        : DEFAULT_AGENT_POLICIES_SETTINGS;

    const settings = useMemo(
      () => mergeClientEffectiveSettings(sharedSettings, localQuery.data?.overrides),
      [sharedSettings, localQuery.data?.overrides],
    );

    const isRunningAgent = composer.context === "agent";
    const overrides = useMemo(
      () => readOverridesFromMetadata(composer.agent.metadata),
      [composer.agent.metadata],
    );
    const runtimeState = useMemo(
      () => readRuntimeStateFromMetadata(composer.agent.metadata),
      [composer.agent.metadata],
    );
    const attachedIds = useMemo(
      () =>
        new Set(
          composer.attachments
            .filter((att) => att.sourceId === POLICY_ATTACHMENT_SOURCE_ID)
            .map((att) => att.item.id),
        ),
      [composer.attachments],
    );

    const sessionActiveCount = useMemo(() => {
      let count = 0;
      for (const rule of settings.policies) {
        const effectiveOn = isRunningAgent
          ? resolveRunningRuleDelivery(
              rule,
              runtimeState,
              overrides[rule.id],
              composer.agent.provider,
              settings.enabled,
              agyHookReadyNow,
            ).effectiveOn
          : isRuleEffectiveForComposer(
              rule,
              overrides[rule.id],
              composer.agent.provider,
              settings.enabled,
              agyHookAvailableForDraft,
            ).effectiveOn;
        if (effectiveOn) {
          count += 1;
        }
      }
      return count;
    }, [
      isRunningAgent,
      runtimeState,
      settings.policies,
      settings.enabled,
      overrides,
      composer.agent.provider,
      agyHookReadyNow,
      agyHookAvailableForDraft,
    ]);

    const attachedCount = attachedIds.size;
    const hasActiveIndicator = isRunningAgent
      ? sessionActiveCount > 0 || attachedCount > 0
      : sessionActiveCount > 0;

    const controlTitle = useMemo(() => {
      if (isRunningAgent) {
        if (sessionActiveCount > 0 && attachedCount > 0) {
          return t("composerControlRunningWithAttachments", {
            active: sessionActiveCount,
            attached: attachedCount,
          });
        }
        const total = sessionActiveCount + attachedCount;
        return total > 0
          ? t("composerControlWithCount", { count: total })
          : t("composerControlTitle");
      }
      return sessionActiveCount > 0
        ? t("composerControlWithCount", { count: sessionActiveCount })
        : t("composerControlTitle");
    }, [isRunningAgent, sessionActiveCount, attachedCount, t]);

    const buildItemForRule = useCallback(
      (rule: PolicyRule): PolicyComboItem => {
        const scopeText = summarizeScopeLabel(rule, t("badgeAllProviders"));
        const ov = overrides[rule.id];

        if (isRunningAgent) {
          const running = resolveRunningRuleDelivery(
            rule,
            runtimeState,
            ov,
            composer.agent.provider,
            settings.enabled,
            agyHookReadyNow,
          );
          const runningGlyph = running.effectiveDelivery === "on-demand" ? "~ " : "✓ ";
          const isAttached = attachedIds.has(rule.id);
          return {
            id: `policy:${rule.id}`,
            kind: "policy",
            policyId: rule.id,
            label: `${isAttached ? "+ " : running.effectiveOn ? runningGlyph : "○ "}${rule.name}`,
            description: isAttached
              ? t("composerAgentAttachedHint")
              : running.effectiveOn
                ? running.effectiveDelivery === "on-demand"
                  ? t("composerAgentAutoOnDemandHint", { scope: scopeText })
                  : t("composerAgentAutoActiveHint", { scope: scopeText })
                : t("composerAgentAttachHint", { scope: scopeText }),
          };
        }

        const { autoOn, effectiveOn, autoDelivery, effectiveDelivery } = isRuleEffectiveForComposer(
          rule,
          ov,
          composer.agent.provider,
          settings.enabled,
          agyHookAvailableForDraft,
        );
        const activeGlyph = effectiveDelivery === "on-demand" ? "~ " : "✓ ";

        const description =
          ov === "enable"
            ? t("composerDraftForcedOn")
            : ov === "disable"
              ? t("composerDraftForcedOff")
              : autoOn
                ? autoDelivery === "on-demand"
                  ? t("composerDraftAutoOnDemand", { scope: scopeText })
                  : t("composerDraftAutoOn", { scope: scopeText })
                : t("composerDraftAutoOff", { scope: scopeText });

        return {
          id: `policy:${rule.id}`,
          kind: "policy",
          policyId: rule.id,
          label: `${effectiveOn ? activeGlyph : "○ "}${rule.name}`,
          description,
        };
      },
      [
        isRunningAgent,
        runtimeState,
        attachedIds,
        overrides,
        settings.enabled,
        composer.agent.provider,
        agyHookReadyNow,
        agyHookAvailableForDraft,
        t,
      ],
    );

    const search = useCallback(
      async ({ query }: { query: string }): Promise<readonly PolicyComboItem[]> => {
        const q = query.trim().toLowerCase();
        const candidateRules = settings.policies.filter((rule) => {
          if (!q && !rule.scope.composerControl) return false;
          if (!q) return true;
          const hay = `${rule.id}\n${rule.name}\n${rule.description}\n${rule.scope.providers.join(" ")}`.toLowerCase();
          return hay.includes(q);
        });

        const items: PolicyComboItem[] = candidateRules.map(buildItemForRule);

        const overrideCount = Object.keys(overrides).length;
        if (!isRunningAgent && overrideCount > 0 && !q) {
          items.push({
            id: "action:reset-overrides",
            kind: "reset-overrides",
            label: t("composerDraftResetLabel"),
            description: t("composerDraftResetDesc", { count: overrideCount }),
          });
        }

        if (!q || "policies studio settings 策略 工作台".includes(q)) {
          items.push({
            id: "action:open-studio",
            kind: "open-studio",
            label: t("composerOpenStudioLabel"),
            description: t("composerOpenStudioDesc"),
          });
        }

        return items;
      },
      [settings.policies, buildItemForRule, overrides, isRunningAgent, t],
    );

    const handleSelect = useCallback(
      async ({ item }: { item: PolicyComboItem }) => {
        if (item.kind === "open-studio") {
          openScreen({
            screenId: "policies",
            params: composer.agent.provider ? { provider: composer.agent.provider } : {},
          });
          return;
        }

        if (item.kind === "reset-overrides") {
          await composer.setMetadata({ [POLICY_OVERRIDES_METADATA_KEY]: null });
          return;
        }

        const policyId = item.policyId;
        if (!policyId) return;
        const rule = settings.policies.find((p) => p.id === policyId);
        if (!rule) return;

        if (isRunningAgent) {
          if (attachedIds.has(rule.id)) {
            composer.removeAttachment({
              sourceId: POLICY_ATTACHMENT_SOURCE_ID,
              itemId: rule.id,
            });
            toast.show(t("removedAttachmentToast", { name: rule.name }), { variant: "info" });
          } else {
            const rendered = await renderAttachment({
              policyId: rule.id,
              provider: composer.agent.provider ?? undefined,
            });
            composer.addAttachment({
              sourceId: POLICY_ATTACHMENT_SOURCE_ID,
              item: rendered.item,
            });
            toast.show(t("attachedPolicyToast", { name: rule.name }), { variant: "success" });
            await composer.focus().catch(() => {});
          }
          return;
        }

        const nextDisposition = cycleDraftOverride(
          rule,
          overrides[rule.id],
          composer.agent.provider,
          settings.enabled,
          agyHookAvailableForDraft,
        );
        const nextMap = { ...overrides };
        if (nextDisposition === null) {
          delete nextMap[rule.id];
        } else {
          nextMap[rule.id] = nextDisposition;
        }
        await composer.setMetadata({
          [POLICY_OVERRIDES_METADATA_KEY]:
            Object.keys(nextMap).length > 0 ? nextMap : null,
        });
      },
      [
        openScreen,
        composer,
        settings.policies,
        settings.enabled,
        agyHookAvailableForDraft,
        isRunningAgent,
        attachedIds,
        renderAttachment,
        toast,
        t,
        overrides,
      ],
    );

    const currentValue = useMemo<ComboboxItem | null>(
      () =>
        hasActiveIndicator
          ? {
              id: "active-summary",
              label: controlTitle,
            }
          : null,
      [hasActiveIndicator, controlTitle],
    );

    return (
      <Combobox
        title={controlTitle}
        icon="ShieldCheck"
        value={currentValue}
        search={search}
        onSelect={handleSelect}
      />
    );
  };
}

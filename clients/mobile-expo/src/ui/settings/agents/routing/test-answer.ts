import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { LOCAL_SIGN_IN_LABEL } from "@traycer/protocol/host/agent/gui/profile-label";
import type { HarnessId } from "@traycer/protocol/host/agent/shared";
import type {
  FallbackPolicy,
  TierCandidate,
} from "@traycer/protocol/host/fallback-policy";
import {
  buildFallbackProfileLabels,
  resolveFallbackProfileLabel,
} from "@/components/chat/fallback/fallback-identity";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import {
  modelsIn,
  rowModels,
  type RoutingCatalogs,
} from "@/components/settings/model-routing/routing-catalogs";
import {
  policyFromDraft,
  type RoutingDraft,
  type RoutingTier,
} from "@/components/settings/model-routing/routing-draft";
import {
  problemSteps,
  testAccounts,
  testLead,
  testRows,
  testTiers,
  type RoutingProblem,
  type TestAccount,
  type TestRow,
  type TestSubject,
  type TestWalk,
} from "@/components/settings/model-routing/routing-test-model";
import { asGuiHarnessId } from "@/components/settings/model-routing/use-routing-computer";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import type { HostRpcRegistry } from "@/lib/host";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import type { Routing } from "./session";

type Client = HostClient<HostRpcRegistry>;
type Providers = ResponseOfMethod<
  HostRpcRegistry,
  "providers.list"
>["providers"];

const NO_PROVIDERS: Providers = [];
const NO_LABELS: ReadonlyMap<string, string> = new Map();

/** What the test starts on: the default tier's first model a provider lists. */
export function defaultTestCandidate(
  draft: RoutingDraft,
  catalogs: RoutingCatalogs,
): TierCandidate | null {
  const isDefault = (tier: RoutingTier): boolean =>
    tier.saved && tier.name === draft.defaultTierGroupId;
  return (
    [
      ...draft.tiers.filter(isDefault),
      ...draft.tiers.filter((tier) => !isDefault(tier)),
    ]
      .flatMap((tier) => tier.candidates)
      .find((candidate) => {
        const models = modelsIn(catalogs, candidate.harnessId);
        return models !== null && rowModels(candidate, models).length > 0;
      }) ?? null
  );
}

function profilesOf(
  providers: Providers,
  harnessId: HarnessId,
): Providers[number]["profiles"] {
  const guiId = asGuiHarnessId(harnessId);
  const providerId = guiId === null ? null : providerCliIdForHarness(guiId);
  return (
    providers.find((entry) => entry.providerId === providerId)?.profiles ?? []
  );
}

/** The model the test stops, by its first match where the row is a pattern. */
export function testedModel(
  candidate: TierCandidate | null,
  catalogs: RoutingCatalogs,
): GuiAgentModelOption | null {
  const models =
    candidate === null ? null : modelsIn(catalogs, candidate.harnessId);
  return candidate === null || models === null
    ? null
    : (rowModels(candidate, models).at(0) ?? null);
}

/** The computer's own walk of the tier, against the unsaved draft. */
function useTierWalk({
  client,
  policy,
  subject,
  walks,
  lists,
  accountId,
  problem,
}: {
  readonly client: Client;
  readonly policy: FallbackPolicy;
  readonly subject: TestSubject | null;
  readonly walks: boolean;
  readonly lists: readonly unknown[];
  readonly accountId: string | null;
  readonly problem: RoutingProblem;
}): TestWalk {
  const source = useConfigurationSource();
  const viewerId = useCloudChatViewerId();
  const harnessId = subject === null ? null : asGuiHarnessId(subject.harnessId);
  const asked =
    walks && subject !== null && harnessId !== null
      ? {
          groups: [...policy.tierGroups],
          defaultTierGroupId: policy.defaultTierGroupId,
          blocked: {
            harnessId,
            model: subject.model,
            profileId: accountId,
            permissionMode: "full_access" as const,
            agentMode: "regular" as const,
            serviceTier: null,
            kind:
              problem === "rate_limit"
                ? ("rate_limit" as const)
                : ("other" as const),
          },
        }
      : null;
  const query = useHostQuery<
    HostRpcRegistry,
    "providers.fallbackPolicy.previewTierGroups"
  >({
    client,
    cacheKeyIdentity:
      source.kind === "pool"
        ? [viewerId, source.environmentId, lists]
        : [lists],
    method: "providers.fallbackPolicy.previewTierGroups",
    params: asked ?? { groups: [], defaultTierGroupId: null },
    options: { enabled: asked !== null, staleTime: 30 * 1000 },
  });
  if (query.isError) return { kind: "failed" };
  return query.data === undefined
    ? { kind: "pending" }
    : { kind: "answered", preview: query.data.candidates };
}

export interface TestAnswer {
  readonly accounts: readonly TestAccount[];
  /** The account the test is on: the one asked for, else the first. */
  readonly account: TestAccount | null;
  readonly model: GuiAgentModelOption | null;
  readonly lead: string;
  readonly rows: readonly TestRow[];
}

/** Where a chat on `candidate` goes when it has `problem`. */
export function useTestAnswer({
  client,
  routing: { draft, catalogs, providerNotice },
  candidate,
  accountId,
  problem,
}: {
  readonly client: Client;
  readonly routing: Routing;
  readonly candidate: TierCandidate | null;
  /** Undefined while no account was picked. */
  readonly accountId: string | null | undefined;
  readonly problem: RoutingProblem;
}): TestAnswer {
  const list = useProvidersListForClient(client, {
    enabled: true,
    subscribed: true,
  }).data;
  const providers = list?.providers ?? NO_PROVIDERS;
  const labels =
    list === undefined ? NO_LABELS : buildFallbackProfileLabels(list);
  const accounts =
    candidate === null
      ? []
      : testAccounts(profilesOf(providers, candidate.harnessId), labels);
  const account =
    accounts.find((entry) => entry.profileId === accountId) ??
    accounts.at(0) ??
    null;
  const from = account?.profileId ?? null;
  const model = testedModel(candidate, catalogs);
  const subject: TestSubject | null =
    candidate === null || model === null
      ? null
      : {
          harnessId: candidate.harnessId,
          model: model.slug,
          label: model.label,
        };
  const policy = policyFromDraft(draft);
  const steps = problemSteps(draft, problem);
  const tiers =
    subject === null
      ? null
      : testTiers(policy, subject, modelsIn(catalogs, subject.harnessId));
  const walk = useTierWalk({
    client,
    policy,
    subject,
    walks: steps.includes("tier") && tiers !== null && tiers.used !== null,
    lists: (tiers?.used?.candidates ?? []).map(({ harnessId }) => {
      const catalog = catalogs.get(harnessId);
      return [
        harnessId,
        catalog?.pending,
        catalog?.models.map((entry) => entry.slug),
      ];
    }),
    accountId: from,
    problem,
  });
  const base = { accounts, account, model };
  if (subject === null || tiers === null)
    return { ...base, lead: "", rows: [] };
  return {
    ...base,
    lead: testLead({
      enabled: draft.enabled,
      tierStep: steps.includes("tier"),
      subject,
      tiers,
    }),
    rows: testRows({
      draft,
      steps,
      subject,
      accounts,
      accountId: from,
      model,
      tier: tiers.used,
      walk,
      problem,
      catalogOf: (harnessId) => catalogs.get(harnessId) ?? null,
      providerNotice,
      modelName: (row, slug) =>
        modelsIn(catalogs, row.harnessId)?.find(
          (option) => option.slug === slug,
        )?.label ?? slug,
      accountName: (harnessId, profileId) => {
        if (profilesOf(providers, harnessId).length === 0) return null;
        return profileId === null
          ? LOCAL_SIGN_IN_LABEL
          : resolveFallbackProfileLabel(labels, profileId);
      },
    }),
  };
}

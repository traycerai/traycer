import { useState, type ComponentProps, type ReactNode } from "react";
import { ChevronDown, X } from "lucide-react";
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
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { harnessLabel } from "@/components/settings/panels/fallback/fallback-harness-label";
import { Button } from "@/components/ui/button";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import type { HostRpcRegistry } from "@/lib/host";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import { cn } from "@/lib/utils";
import {
  policyFromDraft,
  type RoutingDraft,
  type RoutingTier,
  tierDisplayName,
} from "./routing-draft";
import { waitLabel } from "./routing-copy";
import {
  modelsIn,
  rowModels,
  useRoutingCatalogs,
  type RoutingCatalogs,
} from "./routing-catalogs";
import { RoutingModelPicker } from "./routing-model-picker";
import { RoutingSelect } from "./routing-select";
import {
  problemSteps,
  ROUTING_PROBLEMS,
  routingProblem,
  testAccounts,
  testLead,
  testRows,
  testTiers,
  type RoutingProblem,
  type TestAccount,
  type TestRow,
  type TestSubject,
  type TestWalk,
} from "./routing-test-model";
import type { ProviderNotice } from "./use-provider-notice";
import { asGuiHarnessId } from "./use-routing-computer";

/**
 * The model the test starts on: the first row, the default tier's first, whose
 * list reaches a model.
 */
function defaultTestCandidate(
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

const LOCAL_ACCOUNT = "computer";
const ACCOUNT_PREFIX = "account:";

function accountValue(profileId: string | null): string {
  return profileId === null ? LOCAL_ACCOUNT : `${ACCOUNT_PREFIX}${profileId}`;
}

/** The chip naming the model under test; the picker opens from it. */
function TestModelTrigger({
  candidate,
  ...trigger
}: ComponentProps<typeof Button> & {
  readonly candidate: TierCandidate | null;
}): ReactNode {
  const { model } = useTestSubject(candidate);
  return (
    <Button {...trigger} type="button" variant="outline">
      {candidate === null ? (
        "Pick a model"
      ) : (
        <>
          <HarnessIcon harnessId={candidate.harnessId} className={undefined} />
          <span className="sr-only">{harnessLabel(candidate.harnessId)}</span>
          {model?.label ?? candidate.modelFamily}
        </>
      )}
      <ChevronDown aria-hidden />
    </Button>
  );
}

function TestRowLine(props: { readonly row: TestRow }): ReactNode {
  const { row } = props;
  return (
    <li
      className={cn(
        "flex min-h-8 shrink-0 items-center gap-2.5 py-1 text-ui-sm",
        row.number === null && "text-muted-foreground",
      )}
    >
      <span className="w-4 shrink-0 text-muted-foreground tabular-nums">
        {row.number}
      </span>
      {row.harnessId === null ? (
        <span aria-hidden className="size-4 shrink-0" />
      ) : (
        <HarnessIcon harnessId={row.harnessId} className={undefined} />
      )}
      <span
        className={cn(
          "min-w-0 flex-1 wrap-anywhere",
          row.number !== null && "font-medium",
        )}
      >
        {row.name}
      </span>
      {row.note === null ? null : (
        <span className="text-muted-foreground">{row.note}</span>
      )}
      {row.goesHere ? (
        <span className="rounded-md border border-success/30 bg-success/10 px-1.5 text-success-foreground">
          Goes here
        </span>
      ) : null}
    </li>
  );
}

type Providers = ResponseOfMethod<
  HostRpcRegistry,
  "providers.list"
>["providers"];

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

/** The model under test and the computer's own entry for it, once listed. */
function useTestSubject(candidate: TierCandidate | null): {
  readonly model: GuiAgentModelOption | null;
  readonly subject: TestSubject | null;
} {
  const catalogs = useRoutingCatalogs();
  const models =
    candidate === null ? null : modelsIn(catalogs, candidate.harnessId);
  if (candidate === null || models === null)
    return { model: null, subject: null };
  const model = rowModels(candidate, models).at(0);
  if (model === undefined) return { model: null, subject: null };
  return {
    model,
    subject: {
      harnessId: candidate.harnessId,
      model: model.slug,
      label: model.label,
    },
  };
}

/** The computer's walk of the tier for a chat stopped on `subject`. */
function useTierWalk(args: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly policy: FallbackPolicy;
  readonly subject: TestSubject | null;
  /** The tier step runs and a tier is used. */
  readonly walks: boolean;
  /** The used tier's lists; a change asks the computer again. */
  readonly lists: ReadonlyArray<unknown>;
  readonly accountId: string | null;
  readonly problem: RoutingProblem;
}): TestWalk {
  const { client, policy, subject, accountId, problem } = args;
  const source = useConfigurationSource();
  const viewerId = useCloudChatViewerId();
  const harnessId = subject === null ? null : asGuiHarnessId(subject.harnessId);
  const asked =
    args.walks && subject !== null && harnessId !== null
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
        ? [viewerId, source.environmentId, args.lists]
        : [args.lists],
    method: "providers.fallbackPolicy.previewTierGroups",
    params: asked ?? { groups: [], defaultTierGroupId: null },
    options: { enabled: asked !== null, staleTime: 30 * 1000 },
  });
  if (query.isError) return { kind: "failed" };
  return query.data === undefined
    ? { kind: "pending" }
    : { kind: "answered", preview: query.data.candidates };
}

/** The sentence above the rows, and the rows, for the model and problem picked. */
function useTestAnswer(args: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly draft: RoutingDraft;
  readonly candidate: TierCandidate | null;
  readonly providers: Providers;
  readonly labels: ReadonlyMap<string, string>;
  readonly accounts: readonly TestAccount[];
  readonly accountId: string | null;
  readonly problem: RoutingProblem;
  readonly providerNotice: ProviderNotice;
}): {
  readonly lead: string;
  readonly rows: readonly TestRow[];
  /** The tier the tested model moves through. */
  readonly tierId: string | null;
} {
  const { client, draft, providers, labels, accounts, accountId, problem } =
    args;
  const catalogs = useRoutingCatalogs();
  const { model, subject } = useTestSubject(args.candidate);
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
    accountId,
    problem,
  });
  if (subject === null || tiers === null)
    return { lead: "", rows: [], tierId: null };
  return {
    // Only a tier the walk reaches is offered.
    tierId:
      draft.enabled && steps.includes("tier") ? (tiers.used?.id ?? null) : null,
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
      accountId,
      model,
      tier: tiers.used,
      walk,
      problem,
      catalogOf: (harnessId) => catalogs.get(harnessId) ?? null,
      providerNotice: args.providerNotice,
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

const NO_PROVIDERS: Providers = [];
const NO_LABELS: ReadonlyMap<string, string> = new Map();

/** The answer in a sentence: a model, or the step taken when no model is. */
function outcomeLine(row: TestRow, draft: RoutingDraft): string {
  switch (row.key) {
    case "wait":
      return `Waits for the reset, up to ${waitLabel(draft.maxWaitMinutes)}`;
    case "notify":
      return "Stops and notifies you";
    default:
      return `Goes to ${row.name}`;
  }
}

/**
 * "Test a model": says where a chat stopped on one model would go, from the
 * tiers and steps on the page. It tests with full access, on the answering
 * computer's accounts and models.
 */
export function RoutingTestPanel(props: {
  readonly id: string;
  readonly client: HostClient<HostRpcRegistry>;
  readonly draft: RoutingDraft;
  readonly providerNotice: ProviderNotice;
  /** The model picked to test, or `null` for the one it starts on. */
  readonly picked: TierCandidate | null;
  readonly onPick: (candidate: TierCandidate) => void;
  /** Opens a tier in the editor. */
  readonly onShowTier: (key: string) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { id, client, draft } = props;
  const list = useProvidersListForClient(client, {
    enabled: true,
    subscribed: true,
  }).data;
  const providers = list?.providers ?? NO_PROVIDERS;
  const labels =
    list === undefined ? NO_LABELS : buildFallbackProfileLabels(list);
  const [account, setAccount] = useState<string | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);
  const [problem, setProblem] = useState<RoutingProblem>("rate_limit");

  const catalogs = useRoutingCatalogs();
  const candidate = props.picked ?? defaultTestCandidate(draft, catalogs);
  const accounts =
    candidate === null
      ? []
      : testAccounts(profilesOf(providers, candidate.harnessId), labels);
  const chosen =
    accounts.find((entry) => accountValue(entry.profileId) === account) ??
    accounts.at(0) ??
    null;
  const { lead, rows, tierId } = useTestAnswer({
    client,
    draft,
    candidate,
    providers,
    labels,
    accounts,
    accountId: chosen?.profileId ?? null,
    problem,
    providerNotice: props.providerNotice,
  });
  const goes = rows.find((row) => row.goesHere);
  const tier = draft.tiers.find((entry) => entry.name === tierId);
  const skipped = rows.filter((row) => row.number === null).length;

  return (
    <section
      id={id}
      aria-label="Test a model"
      className="flex shrink-0 flex-col gap-3 border-b border-border/60 bg-foreground/3 px-5 py-4 md:max-h-1/2 md:[@container(height<40rem)]:max-h-full md:[@container(height<40rem)]:flex-1"
    >
      <div className="flex items-start gap-2 text-ui-sm">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          If
          <RoutingModelPicker
            client={client}
            tabs="model-only"
            value={candidate}
            onCommit={props.onPick}
            trigger={<TestModelTrigger candidate={candidate} />}
          />
          {chosen === null ? null : (
            <>
              on
              <RoutingSelect
                label="Account"
                value={accountValue(chosen.profileId)}
                options={accounts.map((entry) => ({
                  value: accountValue(entry.profileId),
                  label: entry.name,
                }))}
                disabled={false}
                align="start"
                onChange={setAccount}
              />
            </>
          )}
          has this problem:
          <RoutingSelect
            label="Problem"
            value={problem}
            options={ROUTING_PROBLEMS}
            disabled={false}
            align="start"
            onChange={(value) => setProblem(routingProblem(value))}
          />
        </div>
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          aria-label="Close Test a model"
          onClick={props.onClose}
        >
          <X aria-hidden />
        </Button>
      </div>
      <div className="flex flex-col gap-0.5 text-ui-sm">
        {/* The answer, before the order that led to it. */}
        <p role="status" className="font-medium text-foreground">
          {goes === undefined ? null : outcomeLine(goes, draft)}
        </p>
        {lead === "" ? null : (
          <p className="text-muted-foreground">
            {lead}
            {tier === undefined ? null : (
              <>
                {" "}
                <Button
                  type="button"
                  variant="link"
                  size="inline"
                  onClick={() => props.onShowTier(tier.key)}
                >
                  Edit {tierDisplayName(tier.name)}
                </Button>
              </>
            )}
          </p>
        )}
      </div>
      <ol
        aria-label="Order tried"
        className="flex flex-col overflow-y-auto max-md:max-h-[40dvh] md:min-h-0"
      >
        {rows
          .filter((row) => showSkipped || row.number !== null)
          .map((row) => (
            <TestRowLine key={row.key} row={row} />
          ))}
      </ol>
      {skipped === 0 ? null : (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="self-start"
          aria-expanded={showSkipped}
          onClick={() => setShowSkipped(!showSkipped)}
        >
          {showSkipped ? "Hide skipped" : `Show ${String(skipped)} skipped`}
        </Button>
      )}
    </section>
  );
}

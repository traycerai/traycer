import { useSandboxEnd } from "@/hooks/sandboxes/use-sandbox-end-query";
import type { UseQueryResult } from "@tanstack/react-query";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import { useTrackedSandboxOperation } from "@/stores/sandboxes/unconfirmed-sandbox-operations";
import { SandboxOperationOutcome } from "@/components/hosts/sandbox-operation-outcome";
import type { ReactNode } from "react";
import { toast } from "sonner";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  sandboxSupportReference,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxSettingsEvidence,
  sandboxSettingsFailed,
  sandboxSettingsStepsLine,
} from "@traycer/protocol/host/sandbox-settings";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
  useSandboxWakeString,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import { useSandboxCost } from "@/hooks/sandboxes/use-sandbox-cost-query";
import { useSandboxCosts } from "@/hooks/sandboxes/use-sandbox-costs-query";
import {
  useSandboxList,
  useSandboxRecheck,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  SandboxOperationError,
  sandboxFailureMessageFor,
  type SandboxFailureReader,
} from "@/hooks/sandboxes/sandbox-failure-copy";
import { useSandboxOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import { useOffersAddCredits } from "@/hooks/sandboxes/use-team-billing-admin";
import { useSandboxSettingsStatus } from "@/hooks/sandboxes/use-sandbox-settings-status";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useSampledNow } from "@/lib/relative-time";
import {
  sandboxDetailsEntry,
  type SandboxDetailsExport,
} from "@/lib/sandboxes/sandbox-details-provider";
import { formatSandboxDate } from "@/lib/sandboxes/sandbox-row-lines";
import {
  CANNOT_CONFIRM_YET,
  CHECK_AGAIN,
  SANDBOX_LIST_FAILED,
  sandboxCreditShortLine,
  sandboxVerbFailureLine,
} from "@/lib/sandboxes/sandbox-strings";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  closeSandboxDetails,
  useSandboxDetailsStore,
} from "@/stores/sandboxes/sandbox-details-store";

/**
 * The Details drawer for one sandbox, opened by `openSandboxDetails` from a
 * Sandboxes row, a failed row, the hover card or a notification. Mounted once
 * at the app root. Cloud-backed: it reads the sandbox list and the cost
 * ledger, so it opens for a host that is offline, and reading it never wakes
 * or spends; an awake sandbox's own host adds its settings delivery. It lists
 * nothing it was not opened for.
 */
export function SandboxDetailsDrawerHost(): ReactNode {
  const sandboxId = useSandboxDetailsStore((s) => s.sandboxId);
  return (
    <Sheet
      open={sandboxId !== null}
      onOpenChange={(open) => {
        if (!open) closeSandboxDetails();
      }}
    >
      <SheetContent
        side="right"
        className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-md"
        data-testid="sandbox-details-drawer"
      >
        {sandboxId === null ? null : (
          <SandboxDetailsBody sandboxId={sandboxId} />
        )}
      </SheetContent>
    </Sheet>
  );
}

function SandboxDetailsBody(props: { readonly sandboxId: string }): ReactNode {
  const list = useSandboxList();
  const summary =
    list.data?.sandboxes.find((row) => row.id === props.sandboxId) ?? null;
  if (summary === null)
    return <UnlistedSandboxDetails sandboxId={props.sandboxId} list={list} />;
  return <SandboxDetailsSections summary={summary} />;
}

type UnlistedAnswer = "loading" | "list-failed" | "destroyed" | "unconfirmed";

const UNLISTED_DESCRIPTION: Record<UnlistedAnswer, string> = {
  loading: "Loading this sandbox's details…",
  "list-failed": SANDBOX_LIST_FAILED,
  destroyed: "This sandbox is no longer listed: it was destroyed.",
  unconfirmed: CANNOT_CONFIRM_YET,
};

/** Only the server's own read of the row, a 404 or `destroyed`, says it was destroyed. */
function unlistedAnswer(
  list: UseQueryResult<SandboxListResponse | null>,
  direct: UseQueryResult<SandboxSummary | null>,
): UnlistedAnswer {
  if (list.data === undefined) return list.isError ? "list-failed" : "loading";
  if (direct.data === null || direct.data?.state === "destroyed")
    return "destroyed";
  return direct.isError ? "unconfirmed" : "loading";
}

/**
 * A row the list omits: a held outcome keeps its controls, and otherwise the
 * sandbox's own read decides. A live row shows as it was last read.
 */
function UnlistedSandboxDetails(props: {
  readonly sandboxId: string;
  readonly list: UseQueryResult<SandboxListResponse | null>;
}): ReactNode {
  const { list } = props;
  const held = useTrackedSandboxOperation(props.sandboxId);
  const outcomeHeld = Boolean(held?.evidence);
  const direct = useSandboxEnd(
    props.sandboxId,
    list.data !== undefined && !outcomeHeld,
  );
  const { checkAgain } = useSandboxRecheck(props.sandboxId);
  const live =
    direct.data && direct.data.state !== "destroyed" ? direct.data : null;
  if (live && (!outcomeHeld || direct.dataUpdatedAt >= list.dataUpdatedAt)) {
    return <SandboxDetailsSections summary={live} />;
  }
  if (held?.evidence) {
    return (
      <>
        <SheetHeader>
          <SheetTitle>{held.name}</SheetTitle>
          <SheetDescription>Details</SheetDescription>
        </SheetHeader>
        <SandboxOperationOutcome
          sandboxId={props.sandboxId}
          name={held.name}
          outcome={{
            kind: "evidence",
            ...held.evidence,
            retry: null,
          }}
          placement="details"
        />
      </>
    );
  }
  const answer = unlistedAnswer(list, direct);
  return (
    <>
      <SheetHeader>
        <SheetTitle>Details</SheetTitle>
        <SheetDescription>{UNLISTED_DESCRIPTION[answer]}</SheetDescription>
      </SheetHeader>
      {answer === "list-failed" || answer === "unconfirmed" ? (
        <div className="px-4 pb-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={list.isFetching || direct.isFetching}
            onClick={() =>
              void (answer === "list-failed" ? list.refetch() : checkAgain())
            }
          >
            {answer === "list-failed" ? "Retry" : CHECK_AGAIN}
          </Button>
        </div>
      ) : null}
      <p className="px-4 text-ui-xs text-muted-foreground">
        {`Support reference ${props.sandboxId}`}
      </p>
    </>
  );
}

/**
 * The export with this view's last failed operation's raw code: Details
 * shows only its support reference, and the raw code goes here.
 */
function withOperationFailure(
  exported: SandboxDetailsExport,
  code: string | null,
): SandboxDetailsExport {
  if (code === null) return exported;
  return {
    ...exported,
    status: { ...exported.status, "Operation failure code": code },
  };
}

/**
 * While ownership is unknown, a credits refusal from any pot but the team's reads
 * as it does for that reader, with no amount told as the person's own.
 */
function operationFailureMessage(
  error: Error,
  reader: SandboxFailureReader,
  ownerKnown: boolean,
): string {
  if (!(error instanceof SandboxOperationError)) return error.message;
  const { failure } = error;
  if (
    !ownerKnown &&
    failure.kind === "refused" &&
    failure.code === SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT &&
    failure.reason !== "unverified" &&
    failure.reason !== "unsupported-subscription" &&
    failure.creditSource !== "team"
  ) {
    return sandboxCreditShortLine(
      null,
      failure.creditSource ?? null,
      failure.shortfallMc,
      { waking: true, context: "sentence" },
    );
  }
  return sandboxFailureMessageFor(failure, error.message, reader);
}

function SandboxDetailsSections(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const { summary } = props;
  const operation = useSandboxOperation(summary);
  const outcome = operation?.kind === "evidence" ? operation : null;
  const listCost =
    useSandboxCosts().data?.sandboxes.find(
      (cost) => cost.sandboxId === summary.id,
    ) ?? null;
  const detailCost = useSandboxCost(
    summary,
    (listCost?.currentRateMillicreditsPerHour ?? 0) > 0,
  );
  const wake = useSandboxWakeString(summary);
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const configurations = useSandboxConfigurations();
  const configuration = sandboxConfigurationOf(summary, configurations);
  const buysTeamCredits = useOffersAddCredits(configuration);
  const now = useSampledNow();
  const entry = sandboxDetailsEntry({
    summary,
    cost: detailCost.data ?? listCost,
    wakeString: wake,
    viewerUserId,
    // Personal only once every team answered: a team row from a server
    // that names no creator is never the viewer's.
    personal: configurations.complete && configuration?.kind === "personal",
    now,
    outcome,
  });
  const clipboard = useClipboardCopy({
    resetMs: 2000,
    onSuccess: null,
    onError: () => toast.error("Couldn't copy the diagnostics."),
  });
  return (
    <>
      <SheetHeader>
        <SheetTitle className="wrap-anywhere">{summary.displayName}</SheetTitle>
        <SheetDescription>Details</SheetDescription>
      </SheetHeader>
      <section
        aria-label="Status"
        className="flex flex-col gap-2 px-4 pb-4"
        data-testid="sandbox-details-status"
      >
        <h3 className="text-ui-sm font-medium">Status</h3>
        {outcome === null ? null : (
          <SandboxOperationOutcome
            sandboxId={summary.id}
            name={summary.displayName}
            outcome={outcome}
            placement="details"
          />
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-ui-xs">
          {entry.status
            .filter((row) => {
              if (outcome === null) return true;
              return row.label !== "Failed" && row.label !== "Last report";
            })
            .map((row) => (
              <div key={row.label} className="contents">
                <dt className="text-muted-foreground">{row.label}</dt>
                <dd className="wrap-anywhere">{row.value}</dd>
              </div>
            ))}
        </dl>
      </section>
      <SandboxSettingsDeliverySection summary={summary} />
      <section
        aria-label="History"
        className="flex flex-col gap-2 border-t border-border/60 px-4 py-4"
        data-testid="sandbox-details-history"
      >
        <h3 className="text-ui-sm font-medium">History</h3>
        <ol className="flex list-none flex-col gap-1 p-0 text-ui-xs">
          {operation?.kind === "failed" ? (
            <li
              className="space-y-1 wrap-anywhere"
              data-testid="sandbox-details-operation-failure"
            >
              <p>
                {sandboxVerbFailureLine(operation.verb, summary.displayName)}
              </p>
              <p>
                {operationFailureMessage(
                  operation.error,
                  {
                    buysTeamCredits,
                    teamName:
                      configuration?.kind === "team"
                        ? configuration.teamName
                        : null,
                  },
                  configuration !== null,
                )}
              </p>
              <p>{`Support reference: ${operation.reference}`}</p>
            </li>
          ) : null}
          {entry.history.map((event) => (
            <li
              key={`${event.at}:${event.label}:${event.value}`}
              className="wrap-anywhere"
            >
              {event.at === null ? (
                event.label
              ) : (
                <>
                  <span className="text-muted-foreground">
                    {formatSandboxDate(event.at, true)}
                  </span>
                  {` · ${event.label}`}
                </>
              )}
              {event.value.length === 0 ? null : ` ${event.value}`}
            </li>
          ))}
        </ol>
      </section>
      <section
        aria-label="Export diagnostics"
        className="flex flex-col items-start gap-2 border-t border-border/60 px-4 py-4"
      >
        <h3 className="text-ui-sm font-medium">Export diagnostics</h3>
        <p className="text-ui-xs text-muted-foreground">
          Status and History as data, with no values, sessions or paths.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="sandbox-details-export"
          onClick={() =>
            clipboard.copy(
              JSON.stringify(
                withOperationFailure(
                  entry.export(),
                  operation?.kind === "failed" ? operation.code : null,
                ),
                null,
                2,
              ),
            )
          }
        >
          {clipboard.copied ? "Copied" : "Copy diagnostics"}
        </Button>
      </section>
    </>
  );
}

/**
 * What the sandbox's host says of its configuration's settings: what applied
 * and any settings that failed to apply.
 * Read only while the sandbox is awake; reading it never wakes one.
 */
function SandboxSettingsDeliverySection(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const status = useSandboxSettingsStatus(props.summary).data;
  if (props.summary.state !== "awake") return null;
  const items = status?.items ?? [];
  const steps = sandboxSettingsStepsLine(
    sandboxSettingsEvidence(items, props.summary.guestConfigured),
  );
  // The Support reference row above names a reference only for a mapped
  // failure code; a settings failure without one is SBX-0520.
  const reference =
    (props.summary.guestConfigured === false || sandboxSettingsFailed(items)) &&
    sandboxSupportReference(props.summary.failureCode) === null
      ? "SBX-0520"
      : null;
  if (steps.length === 0) return null;
  return (
    <section
      aria-label="Settings delivery"
      className="flex flex-col gap-2 border-t border-border/60 px-4 py-4"
      data-testid="sandbox-details-settings-delivery"
    >
      <h3 className="text-ui-sm font-medium">Settings delivery</h3>
      {steps.length === 0 ? null : <p className="text-ui-xs">{steps}</p>}
      {reference === null ? null : (
        <p className="text-ui-xs text-muted-foreground">
          {`Support reference: ${reference}`}
        </p>
      )}
    </section>
  );
}

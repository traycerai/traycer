import { SandboxWakeMenuItem } from "@/components/sandboxes/sandbox-wake-menu-item";
import { useSandboxWakeGuard } from "@/hooks/sandboxes/use-sandbox-wake-guard";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxCapacityWait } from "@/components/hosts/sandbox-capacity-wait";
import { useContext, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { STAGE_DEFAULT_IDLE_MINUTES } from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  SandboxDestroyDialog,
  SandboxStopDialog,
  SandboxSuspendDialog,
} from "@/components/hosts/sandbox-confirm-dialogs";
import { toastSandboxVerbOutcome } from "@/components/hosts/sandbox-confirm-model";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import { SandboxStatusRow } from "@/components/sandboxes/sandbox-status-row";
import { SandboxTile } from "@/components/sandboxes/sandbox-tile";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useSandboxesCostToday } from "@/hooks/sandboxes/use-sandboxes-cost-today";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { formatMemory } from "@/lib/sandboxes/sandbox-pricing";
import { useSandboxGuestReading } from "@/hooks/sandboxes/use-sandbox-guest-reading";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import { formatCpuPercent } from "@/lib/resources/format-resource-usage";
import { formatMemoryBytesOrUnavailable } from "@/lib/resources/memory-metric";
import type { GuestResourceSnapshotWire } from "@traycer/protocol/host/resources/subscribe";
import { sandboxRowActionLabel } from "@/lib/sandboxes/sandbox-row-lines";
import { openSandboxUsageFromCard } from "@/stores/sandboxes/sandbox-usage-navigation";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import { useTeamBillingAdmin } from "@/hooks/sandboxes/use-team-billing-admin";
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import {
  sandboxOperationShown,
  sandboxRetryConfirmation,
  suspendTarget,
  useSandboxOperation,
  type SandboxRowOperation,
  type SandboxRowVerb,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { sandboxFrozenOffersAddCredits } from "@/lib/sandboxes/sandbox-row-lines";
import {
  sandboxCardOffer,
  sandboxIdleTag,
  sandboxShapeTags,
  sandboxStatusPills,
  sandboxStatusQuiet,
  sandboxStatusTimer,
  type SandboxCardOffer,
} from "@/lib/sandboxes/sandbox-status-row";

interface LiveSandboxStatusRowProps {
  readonly summary: SandboxSummary;
  /** A read-only surface can open sandbox information and change nothing. */
  readonly readOnly: boolean;
  readonly className: string | undefined;
  readonly testId: string | undefined;
}

/** What a listed sandbox's row and tile both offer: its details and actions. */
interface LiveSandboxControls {
  /** Opens the sandbox's details; `null` with no task open around it. */
  readonly onSelect: (() => void) | null;
  readonly actions: ReactNode;
  readonly notice: ReactNode;
}

function useLiveSandboxControls(
  summary: SandboxSummary,
  readOnly: boolean,
): LiveSandboxControls {
  const epic = useMaybeOpenEpicHandle();
  const configuration = sandboxConfigurationOf(
    summary,
    useSandboxConfigurations(),
  );
  // Settings' answer for the row; only an out-of-credits row reads it, so
  // only that row asks whether the person is the team's Admin.
  const teamBillingAdmin = useTeamBillingAdmin(
    summary.frozen && configuration?.kind === "team"
      ? configuration.teamId
      : null,
  );
  const frozenOffersAddCredits =
    configuration !== null &&
    sandboxFrozenOffersAddCredits(configuration, teamBillingAdmin);
  const offer = sandboxCardOffer(summary, frozenOffersAddCredits);
  // A read-only row, or one waiting for capacity, shows no actions.
  const acts = !readOnly && sandboxCapacityWait(summary) === null;
  const dialog = useCardDialog(offer, acts);
  const operation = useSandboxOperation(summary.id);
  const notice = acts ? cardNotice(summary, operation, offer) : null;
  return {
    onSelect:
      epic === null
        ? null
        : () =>
            openSandboxUsageFromCard(
              epic.epicId,
              summary.id,
              summary.displayName,
            ),
    actions: liveRowActions(summary, offer, readOnly, dialog),
    notice:
      notice === null ? null : (
        <SandboxCardNotice
          canSuspend={offer.rest === "suspend"}
          summary={summary}
          operation={notice}
          onConfirm={dialog.set}
        />
      ),
  };
}

/**
 * A listed sandbox as a line of the Sandboxes panel: its live state, how
 * long, its details, and its available lifecycle actions.
 */
export function LiveSandboxStatusRow(
  props: LiveSandboxStatusRowProps,
): ReactNode {
  const { summary } = props;
  const controls = useLiveSandboxControls(summary, props.readOnly);
  const idleTag = sandboxIdleTag(
    summary,
    summary.idleMinutes ?? STAGE_DEFAULT_IDLE_MINUTES,
  );
  const shape = sandboxShapeTags(summary);
  return (
    <SandboxStatusRow
      name={summary.displayName}
      pills={sandboxStatusPills(summary)}
      timer={sandboxStatusTimer(summary, null)}
      details={idleTag === null ? shape : [...shape, idleTag]}
      onSelect={controls.onSelect}
      usage={<SandboxCardUsage summary={summary} />}
      actions={controls.actions}
      notice={controls.notice}
      quiet={sandboxStatusQuiet(summary.state)}
      className={props.className}
      testId={props.testId}
    />
  );
}

/** A listed sandbox as a tile of the chat's sandbox card. */
export function LiveSandboxTile(props: {
  readonly summary: SandboxSummary;
  /** When its creation began, for the elapsed shown while it comes up. */
  readonly creatingSince: number;
  /** A read-only surface can open sandbox information and change nothing. */
  readonly readOnly: boolean;
  readonly worker: ReactNode;
  readonly shape: string | null;
}): ReactNode {
  const { summary } = props;
  const cost = useSandboxesCostToday([summary.id]);
  const controls = useLiveSandboxControls(summary, props.readOnly);
  return (
    <SandboxTile
      name={summary.displayName}
      pills={sandboxStatusPills(summary)}
      timer={sandboxStatusTimer(summary, props.creatingSince)}
      worker={props.worker}
      shape={props.shape}
      cost={cost === null ? null : formatSandboxMillicredits(cost)}
      onSelect={controls.onSelect}
      actions={controls.actions}
      notice={controls.notice}
      quiet={sandboxStatusQuiet(summary.state)}
    />
  );
}

function liveRowActions(
  summary: SandboxSummary,
  offer: SandboxCardOffer,
  readOnly: boolean,
  dialog: CardDialogState,
): ReactNode {
  if (readOnly) return null;
  if (sandboxCapacityWait(summary) !== null)
    return <SandboxCapacityWait summary={summary} actionOnly />;
  if (offer.rest === null && offer.wake === null && !offer.destroy) return null;
  return (
    <SandboxStatusRowButtons summary={summary} offer={offer} dialog={dialog} />
  );
}

function SandboxCardUsage(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const binding = useContext(StreamRuntimeContext);
  const instance =
    binding?.hostId === props.summary.hostId
      ? binding.wsStreamClient.instanceId
      : null;
  const reading = useSandboxGuestReading(
    props.summary.hostId,
    props.summary.state === "awake",
    instance,
  );
  const cost = useSandboxesCostToday([props.summary.id]);
  return (
    <span className="flex flex-col text-ui-xs text-muted-foreground">
      <span>
        {sandboxCardResourceLine(props.summary, reading?.guest ?? null)}
      </span>
      <span>
        {reading === null ? null : `${String(reading.trackedCount)} running · `}
        {cost === null
          ? "Cost unavailable"
          : `Estimated today · ${formatSandboxMillicredits(cost)}`}
      </span>
    </span>
  );
}

function sandboxCardResourceLine(
  summary: SandboxSummary,
  guest: GuestResourceSnapshotWire | null,
): string {
  if (summary.state === "suspended" || summary.state === "stopped")
    return "Not running";
  if (
    summary.state === "awake" &&
    guest !== null &&
    (guest.cpuPercent !== null || guest.memoryUsedBytes !== null)
  ) {
    const cpu =
      guest.cpuPercent === null
        ? "unavailable"
        : formatCpuPercent(guest.cpuPercent);
    return `CPU ${cpu} · Memory ${formatMemoryBytesOrUnavailable(guest.memoryUsedBytes)} of ${formatMemoryBytesOrUnavailable(guest.memoryTotalBytes)}`;
  }
  const label = summary.grows === undefined ? "Configured" : "Starting";
  return `${label} capacity: ${String(summary.cpus)} vCPU · ${formatMemory(summary.memoryMb)}`;
}

/** The card's verbs that ask in a dialog; a wake says its price in the menu. */
type CardDialog = "suspend" | "stop" | "destroy";

function cardOffers(offer: SandboxCardOffer, verb: SandboxRowVerb): boolean {
  if (verb === "destroy") return offer.destroy;
  return verb === offer.rest || verb === offer.wake;
}

interface CardDialogState {
  readonly open: CardDialog | null;
  readonly set: (dialog: CardDialog | null) => void;
}

/**
 * The card's open confirmation, shared by its menu and its notice's Retry. It
 * closes once its action is no longer offered, as the Settings row's does, or
 * once the row shows no actions (`acts` false). Cleared during render, not
 * masked, so neither a sandbox that comes back nor a row that can act again
 * reopens it.
 */
function useCardDialog(
  offer: SandboxCardOffer,
  acts: boolean,
): CardDialogState {
  const [open, setOpen] = useState<CardDialog | null>(null);
  if (open !== null && (!acts || !cardOffers(offer, open))) setOpen(null);
  return { open, set: setOpen };
}

/**
 * What the card says of its last action: a Suspend, Stop, Resume, Start or
 * Destroy that failed, or a guarded Destroy the server skipped because the
 * sandbox woke.
 */
function cardNotice(
  summary: SandboxSummary,
  operation: SandboxRowOperation | null,
  offer: SandboxCardOffer,
): SandboxRowOperation | null {
  if (operation?.kind === "skipped") return operation;
  if (operation?.kind !== "failed") return null;
  return sandboxOperationShown(summary.kind, operation, (verb) =>
    cardOffers(offer, verb),
  );
}

function SandboxStatusRowButtons(props: {
  readonly summary: SandboxSummary;
  readonly offer: SandboxCardOffer;
  readonly dialog: CardDialogState;
}): ReactNode {
  const { summary, offer } = props;
  const dialog = props.dialog.open;
  const setDialog = props.dialog.set;
  const operation = useSandboxOperation(summary.id);
  const verb = useSandboxVerb(summary);
  const guard = useSandboxWakeGuard({
    sandbox: summary,
    configuration: null,
    priceOnScreen: false,
  });
  return (
    <>
      <DropdownMenu onOpenChange={guard.dismiss}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Actions for ${summary.displayName}`}
            disabled={operation?.kind === "pending"}
            aria-busy={operation?.kind === "pending"}
          >
            {operation?.kind === "pending" ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : (
              <MoreHorizontal aria-hidden />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {offer.rest === null ? null : (
            <DropdownMenuItem onSelect={() => setDialog(offer.rest)}>
              {sandboxRowActionLabel(offer.rest)}
            </DropdownMenuItem>
          )}
          {offer.wake === null ? null : (
            <SandboxWakeMenuItem
              guard={guard}
              disabled={false}
              testId={undefined}
              onWake={() => {
                const pressed = offer.wake;
                if (pressed !== null)
                  verb.mutate(pressed, {
                    onSuccess: (outcome) =>
                      toastSandboxVerbOutcome(
                        pressed,
                        outcome,
                        summary.displayName,
                      ),
                  });
              }}
            >
              {sandboxRowActionLabel(offer.wake)}
            </SandboxWakeMenuItem>
          )}
          {offer.destroy ? (
            <>
              {offer.rest === null && offer.wake === null ? null : (
                <DropdownMenuSeparator />
              )}
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => setDialog("destroy")}
              >
                Destroy sandbox…
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <SandboxSuspendDialog
        sandbox={summary}
        open={dialog === "suspend"}
        onOpenChange={(open) => setDialog(open ? "suspend" : null)}
      />
      <SandboxStopDialog
        sandbox={summary}
        name={summary.displayName}
        open={dialog === "stop"}
        onOpenChange={(open) => setDialog(open ? "stop" : null)}
      />
      <SandboxDestroyDialog
        sandbox={summary}
        name={summary.displayName}
        hostState={undefined}
        open={dialog === "destroy"}
        onOpenChange={(open) => setDialog(open ? "destroy" : null)}
        onDestroyed={null}
      />
    </>
  );
}

/** The card's notice, with the line and remedies every sandbox surface shows. */
function SandboxCardNotice(props: {
  readonly summary: SandboxSummary;
  readonly canSuspend: boolean;
  readonly operation: SandboxRowOperation;
  /** Opens the card's confirmation, which a pod's Retry asks again in. */
  readonly onConfirm: (dialog: "stop" | "destroy") => void;
}): ReactNode {
  const { summary, operation } = props;
  const configuration = sandboxConfigurationOf(
    summary,
    useSandboxConfigurations(),
  );
  const verb = useSandboxVerb(summary);
  const destroy = useSandboxDestroy(summary);
  return (
    <SandboxOperationFailure
      suspendTarget={suspendTarget(summary, props.canSuspend)}
      sandboxId={summary.id}
      name={summary.displayName}
      configuration={configuration ?? undefined}
      operation={operation}
      busy={verb.isPending || destroy.isPending}
      onRetry={(pressed) => {
        const confirmation = sandboxRetryConfirmation(summary.kind, pressed);
        if (confirmation !== null) {
          props.onConfirm(confirmation);
          return;
        }
        if (pressed === "destroy") {
          destroy.mutate(
            operation.kind === "failed" ? operation.destroyRequest : undefined,
          );
          return;
        }
        verb.mutate(pressed, {
          onSuccess: (outcome) =>
            toastSandboxVerbOutcome(pressed, outcome, summary.displayName),
        });
      }}
    />
  );
}

import { withListTrigger } from "@/lib/list-reads";
import { useQueryClient } from "@tanstack/react-query";
import { SandboxCapacityWait } from "@/components/hosts/sandbox-capacity-wait";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import {
  HOST_FROZEN_WORD,
  hostSandboxStateWord,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import { cn } from "@/lib/utils";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxLifecycleVerb } from "@traycer/protocol/host/sandbox-control";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostSandboxFacts,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  SANDBOX_OUT_OF_CREDITS,
  sandboxCapacityWait,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  sandboxFrozenLine,
  sandboxTeamFrozenLine,
  sandboxTileOverlay,
  type SandboxTileOverlay,
} from "@/components/hosts/sandbox-card-model";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import type { BuyingOffer } from "@/lib/buying/buying-offer";
import { useSandboxPayerLost } from "@/hooks/sandboxes/use-account-credits";
import { useSandboxHostPayer } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useSandboxCosts } from "@/hooks/sandboxes/use-sandbox-costs-query";
import {
  useSandboxList,
  useSandboxListAnswered,
  useSandboxRow,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxCostsObserver } from "@/hooks/sandboxes/use-refresh-sandbox-costs";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import {
  sandboxOperationShown,
  useSandboxOperation,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { useHostBinding } from "@/lib/host";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { sandboxKeptFilesMc } from "@/lib/sandboxes/sandbox-balance";
import {
  sandboxFrozenClock,
  sandboxPayerChangeDue,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  sandboxKeptFilesLine,
  TEAM_NO_LONGER_PAYS,
  teamPaysForIt,
} from "@/lib/sandboxes/sandbox-strings";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { TeamHostDisclosure } from "@/components/hosts/team-host-disclosure";
import { TileDoorCoverLayer } from "@/components/hosts/tile-door-cover";
import { useTileDoorCover } from "@/hooks/host/use-tile-door-cover";
import { useHoldNobodySignedInSession } from "@/hooks/host/use-hold-nobody-signed-in-session";
import type { DoorStateCoverVariant } from "@/lib/host/window-narration";
import { requestSandboxPage } from "@/stores/sandboxes/sandbox-page-request-store";
import { coverBrowserGuestTiles } from "@/lib/browser-view/guest/persistent-browser-guest-host";

/**
 * Wraps a tile's body and carries its team-host disclosure. On a sandbox host
 * that is frozen, asleep or waking, a tile's body stays mounted,
 * hidden and inert, while the overlay owns its status and actions:
 * the state beside Out of credits (with its removal date when known),
 * "Suspended, resumes on your next action" with Resume, "Stopped" with Start,
 * or "Resuming" / "Starting" while it comes back.
 *
 * The hidden body is `inert` while an overlay shows: out of the tab order,
 * deaf to keystrokes (a terminal's textarea would otherwise take them and
 * swallow Tab before it reached Resume) and hidden from assistive tech, which
 * would read the tile as live. The `contents` wrapper is there on every
 * render of every tile, sandbox or not and overlay or not, so neither the
 * directory's first answer nor toggling `inert` ever remounts the body.
 *
 * Reads the tile's own host (`useTabHostId`). A `staysOpen` tile owns its lifecycle
 * surfaces and stays interactive; its team disclosure still mounts here.
 * Any tile, `staysOpen` or not, on a computer that is not the window's own is hidden
 * the same way under its door cover (`TileDoorCoverLayer`) while that computer
 * refuses this account with a state of its own. With no host runtime above the tile
 * at all the children come back unwrapped: there is no directory to read.
 */
export function SandboxTileStateFrame(props: {
  /** A conversation or a message box, which says the sandbox's state itself. */
  readonly staysOpen: boolean;
  readonly children: ReactNode;
}): ReactNode {
  // A tile rendered with no host runtime above it (a shell mounted bare, a
  // tile under test) has no directory to read and no sandbox to frame.
  if (useHostBinding() === null) return props.children;
  return (
    <SandboxTileStateFrameInRuntime staysOpen={props.staysOpen}>
      {props.children}
    </SandboxTileStateFrameInRuntime>
  );
}

function SandboxTileStateFrameInRuntime(props: {
  readonly staysOpen: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const hostId = useTabHostId();
  const entry = useHostDirectoryEntry(hostId);
  const facts =
    entry !== null && isRemoteHostDirectoryEntry(entry) ? entry.sandbox : null;
  // The same two wrappers for every tile, from the first render: a restored
  // tile mounts before the directory answers, and wrapping its body only once
  // the entry says "sandbox" would move the body under new parents and
  // remount it (a browser guest reloads, a terminal session is torn down),
  // awake sandbox or not. Only the overlay and `inert` vary.
  const waking =
    useIsMutatingOf({ mutationKey: sandboxMutationKeys.wake(hostId) }) > 0;
  const catchingUp =
    useIsMutatingOf({ mutationKey: sandboxMutationKeys.wakeCatchUp(hostId) }) >
    0;
  const sandboxTile = !props.staysOpen && facts !== null;
  const summary =
    useSandboxRow("hostId", sandboxTile ? hostId : null, sandboxTile) ?? null;
  const stateOverlay = sandboxTile
    ? listedTileOverlay(facts, summary, catchingUp)
    : null;
  const overlay = wakingOverlay(stateOverlay, waking);
  // A sandbox's own state comes first: asleep or frozen, it is not answering.
  const doorCover = useTileDoorCover(hostId);
  useHoldNobodySignedInSession(hostId);
  const hidden = overlay !== null || doorCover !== null;
  const bodyRef = useRef<HTMLDivElement>(null);
  // A page drawn natively is outside the tile, above the whole app: it is
  // hidden with the body, so the overlay shows and takes the pointer.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!hidden || body === null) return;
    return coverBrowserGuestTiles(body);
  }, [hidden]);
  return (
    <div
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col"
      data-sandbox-tile-state={overlay === null ? "live" : overlay.kind}
    >
      <div
        ref={bodyRef}
        className={cn("contents", hidden && "invisible")}
        inert={hidden}
        aria-hidden={hidden ? true : undefined}
      >
        {props.children}
      </div>
      {facts === null ||
      facts.ownerTeamId === null ||
      facts.ownerTeamName === null ? null : (
        <TeamHostDisclosure
          hostId={hostId}
          teamId={facts.ownerTeamId}
          teamName={facts.ownerTeamName}
        />
      )}
      <TileOverlay
        hostId={hostId}
        overlay={overlay}
        doorCover={doorCover}
        facts={facts}
        summary={summary}
      />
    </div>
  );
}

/**
 * `catchingUp`: this window's wake just landed and the directory is still
 * being read up to it. Only then is an awake row newer than the directory's
 * word; at any other time it can be the row from before the last sleep.
 */
function listedTileOverlay(
  facts: RemoteHostSandboxFacts,
  summary: SandboxSummary | null,
  catchingUp: boolean,
): SandboxTileOverlay | null {
  if (catchingUp && summary?.state === "awake")
    return sandboxTileOverlay(summary.state, facts.frozen || summary.frozen);
  if (summary !== null && sandboxCapacityWait(summary) !== null)
    return sandboxTileOverlay(summary.state, false);
  return sandboxTileOverlay(facts.state, facts.frozen);
}

function TileOverlay(props: {
  readonly hostId: string;
  readonly overlay: SandboxTileOverlay | null;
  readonly doorCover: DoorStateCoverVariant | null;
  readonly facts: RemoteHostSandboxFacts | null;
  readonly summary: SandboxSummary | null;
}): ReactNode {
  const { overlay, facts } = props;
  if (overlay === null) {
    return props.doorCover === null ? null : (
      <TileDoorCoverLayer hostId={props.hostId} cover={props.doorCover} />
    );
  }
  return (
    <SandboxTileOverlayLayer
      hostId={props.hostId}
      overlay={overlay}
      state={facts?.state ?? null}
      summary={props.summary}
    />
  );
}

/** The Personal remedy only on the person's own sandbox; no remedy while it is not known whose. */
function frozenCauseFor(
  payer: StageConfiguration | null,
  offer: BuyingOffer,
): string {
  if (payer?.kind === "personal") return sandboxFrozenLine(null, offer);
  if (payer?.kind === "team" && payer.teamName.length > 0) {
    return payer.paysForOwn
      ? `${HOST_FROZEN_WORD}. ${teamPaysForIt(payer.teamName)}.`
      : sandboxTeamFrozenLine(payer.teamName);
  }
  return SANDBOX_OUT_OF_CREDITS;
}

/** A tab-open wake takes precedence over the directory's resting state. */
function wakingOverlay(
  overlay: SandboxTileOverlay | null,
  waking: boolean,
): SandboxTileOverlay | null {
  if (!waking || overlay?.kind !== "asleep") return overlay;
  return {
    kind: "moving",
    message: overlay.verb === "start" ? "Starting" : "Resuming",
  };
}

function SandboxTileOverlayLayer(props: {
  readonly hostId: string;
  readonly overlay: SandboxTileOverlay;
  readonly state: HostSandboxState | null;
  readonly summary: SandboxSummary | null;
}): ReactNode {
  const { overlay, summary } = props;
  const waiting = summary !== null && sandboxCapacityWait(summary) !== null;
  const payer = useSandboxHostPayer(props.hostId);
  const payerLost = useSandboxPayerLost();
  const offer = useBuyingOffer();
  const frozenCause =
    summary !== null && sandboxPayerChangeDue(summary, payerLost(summary))
      ? TEAM_NO_LONGER_PAYS
      : frozenCauseFor(payer, offer);
  const removal =
    summary === null ? null : sandboxFrozenClock(summary.frozenAt);
  // Every overlay reads the cost list, not only a frozen one: a tile overlaid
  // while asleep stays mounted when its sandbox freezes, and the observer
  // refetches the list on that change, so the amount follows. The price: an
  // asleep or moving tile keeps the list's minute poll running while any
  // sandbox accrues or is frozen, even where nothing else on screen reads it.
  useSandboxCostsObserver();
  const costs = useSandboxCosts();
  const keptFilesMc = sandboxKeptFilesMc(
    costs.data?.sandboxes.find((row) => row.sandboxId === summary?.id) ?? null,
    overlay.kind === "frozen",
  );
  return (
    <div
      data-testid="sandbox-tile-overlay"
      data-kind={overlay.kind}
      className="absolute inset-0 z-10 flex items-center justify-center bg-background/70 p-4 backdrop-grayscale"
    >
      <div
        role="status"
        className="flex max-w-sm flex-col items-center gap-2 text-center text-ui-sm"
      >
        {overlay.kind === "frozen" ? (
          <>
            <p className="font-medium text-warning-foreground">
              {props.state === null
                ? ""
                : `${hostSandboxStateWord(props.state)} · `}
              {frozenCause}
            </p>
            {keptFilesMc === null ? null : (
              <p
                className="text-muted-foreground"
                data-testid="sandbox-tile-overlay-kept-files"
              >
                {sandboxKeptFilesLine(keptFilesMc)}
              </p>
            )}
            {removal === null ? null : (
              <p className="text-muted-foreground">{removal}</p>
            )}
          </>
        ) : null}
        {waiting ? <SandboxCapacityWait summary={summary} /> : null}
        {!waiting && overlay.kind === "moving" ? (
          <p className="flex items-center gap-2 font-medium text-foreground">
            <AgentSpinningDots
              className={undefined}
              testId="sandbox-tile-overlay-spinner"
              variant={undefined}
            />
            {overlay.message}
          </p>
        ) : null}
        {overlay.kind === "asleep" ? (
          <>
            <p className="font-medium text-foreground">{overlay.message}</p>
            {summary !== null ? (
              <SandboxTileWakeButton
                summary={summary}
                verb={overlay.verb}
                label={overlay.label}
                variant="default"
              />
            ) : (
              <SandboxTileRowMissing />
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

/**
 * What the asleep overlay offers when the sandbox list has no row for it, so
 * there is no sandbox id to wake: a retry, when the first list read FAILED (which would
 * otherwise leave the overlay with no button and nothing to try); nothing
 * while the list is still being read.
 */
function SandboxTileRowMissing(): ReactNode {
  const list = useSandboxListAnswered();
  if (list.data !== undefined || !list.isError) return null;
  return <SandboxTileListRetry retry={list.refetch} />;
}

function SandboxTileListRetry({
  retry,
}: {
  readonly retry: () => Promise<unknown>;
}): ReactNode {
  // Track fetching only while the button is visible. Mounting it must not retry.
  const queryClient = useQueryClient();
  const { isFetching } = useSandboxList(false);
  return (
    <>
      <p className="text-muted-foreground">Couldn&apos;t load this sandbox.</p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={isFetching}
        data-testid="sandbox-tile-overlay-retry-list"
        onClick={() =>
          void withListTrigger(queryClient, "sandbox-query:user-action", () =>
            retry(),
          )
        }
      >
        {isFetching ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        Try again
      </Button>
    </>
  );
}

export function SandboxTileWakeButton(props: {
  readonly summary: SandboxSummary;
  readonly verb: SandboxLifecycleVerb;
  readonly label: string;
  readonly variant: "default" | "outline";
}): ReactNode {
  const verb = useSandboxVerb(props.summary);
  const operation = useSandboxOperation(props.summary.id);
  const pending = operation?.kind === "pending";
  const showPending =
    pending && (operation.verb !== "resume" || props.verb === "resume");
  // The overlay offers only its wake, so a pod's other failures are not said
  // here and its Retry can send nothing else.
  const shown = sandboxOperationShown(
    props.summary.kind,
    operation,
    (offered) => offered === props.verb,
  );
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant={props.variant}
        disabled={pending}
        data-testid="sandbox-tile-overlay-wake"
        onClick={() => verb.mutate(props.verb)}
      >
        {showPending ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        {props.label}
      </Button>
      <SandboxOperationFailure
        sandboxId={props.summary.id}
        hostId={props.summary.hostId}
        name={props.summary.displayName}
        operation={
          shown?.kind === "failed" && shown.verb !== "destroy" ? shown : null
        }
        busy={pending}
        onDetails={() => requestSandboxPage(props.summary.id, null)}
        onRetry={(pressed) => {
          if (pressed !== "destroy") verb.mutate(pressed);
        }}
      />
    </>
  );
}

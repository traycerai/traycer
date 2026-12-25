import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  describeUpdateOperation,
  operationProgressBytes,
  operationProgressPercent,
  showsProgressBar,
} from "@/components/home/host-update-operation-copy";
import {
  describeHostOfflineNotice,
  inFlightUpdateKind,
} from "@/components/settings/panels/host-overview-status-model";
import { deriveUpdateAffordance } from "@/components/settings/panels/my-hosts-model";
import {
  automaticActivationParkOf,
  matchesActivationPark,
} from "@/lib/host/fleet-update/canonical-status-observation";
import {
  isQuietUpdateView,
  offersForceRestart,
  type FleetUpdateView,
} from "@/lib/host/fleet-update/fleet-update-view";
import { providerDisplayName } from "@/lib/provider-ordering";
import {
  HOST_UPDATE_COMPLETE_ACKNOWLEDGE_MS,
  useHostUpdateBannerStore,
} from "@/stores/settings/host-update-banner-store";
import {
  previousAccountWords,
  type PreviousAccountHeld,
} from "@traycer-clients/shared/host-client/previous-account-words";
import { useAppearance } from "../../../appearance";
import { toast } from "../../../shell/toast";
import { confirmDestructive, Group, Row, rpc } from "../../controls";
import { useCell } from "../cell";
import {
  describeApplyNowConfirmation,
  sameBusyBreakdown,
} from "../reference/apply-now";
import {
  boundDispatchForceLabel,
  boundDispatchMessage,
  boundDispatchTitle,
  deriveActivationAutoOpen,
  forceUpdateMessage,
  type BoundDispatchConfirmation,
} from "../reference/host-lifecycle";
import { ask } from "./ask";
import type { HostControl } from "./control";
import { sayFailed } from "./failed";
import type { HostState } from "./state";
import { usePolicyWrite, useRestart } from "./work";

/** What a computer wants the person to know or decide, above everything else. */
export function HostNotices({
  host,
  control,
  incarnation,
  onDoctor,
}: {
  host: HostState;
  control: HostControl;
  incarnation: string;
  onDoctor: () => void;
}) {
  const offline = host.phase === "offline";
  const previous = usePreviousAccount(host);
  return (
    <>
      {previous !== null && <PreviousAccount host={host} held={previous} />}
      {offline && previous === null && (
        <Group
          footer={describeHostOfflineNotice({
            hostName: host.name,
            view: control.facts.view,
            accountKnowsHost: host.item !== null,
          })}
        >
          <Row
            label={`Can’t reach ${host.name}`}
            detail="Try again"
            symbol="wifi.slash"
            chevron={false}
            onPress={host.retry}
          />
        </Group>
      )}
      {!offline && (
        <Operation
          host={host}
          control={control}
          incarnation={incarnation}
          onDoctor={onDoctor}
        />
      )}
      {host.phase === "usable" && <DrainGate host={host} control={control} />}
    </>
  );
}

export function usePreviousAccount(
  host: HostState,
): PreviousAccountHeld | null {
  const read = useCell(
    host.remote !== null && host.supports("host.previousAccount.read")
      ? (host.live?.previousAccount ?? null)
      : null,
  );
  return host.remote !== null && read.data?.held === true ? read.data : null;
}

function PreviousAccount({
  host,
  held,
}: {
  host: HostState;
  held: PreviousAccountHeld;
}) {
  const [removing, setRemoving] = useState(false);
  const [stale, setStale] = useState<string | null>(null);
  const words = previousAccountWords(held, providerDisplayName);
  const remove = async () => {
    const { remote, live } = host;
    if (remote === null || live === null) return;
    setRemoving(true);
    try {
      const { outcome } = await rpc(remote, "host.previousAccount.remove", {
        planRef: held.planRef,
      });
      if (outcome === "failed")
        toast({
          message: "Couldn't remove the previous account's settings.",
          tone: "error",
        });
      if (outcome === "stale") setStale(held.planRef);
    } catch (error) {
      sayFailed(error, "Couldn't remove the previous account's settings.");
    } finally {
      setRemoving(false);
      void live.previousAccount.reread();
    }
  };
  return (
    <Group
      footer={`Previous account's settings are still on ${host.name}: ${words.total}.`}
    >
      <Row
        label="Remove…"
        symbol="trash"
        destructive
        busy={removing}
        disabled={stale === held.planRef}
        onPress={() =>
          confirmDestructive({
            title: "Remove the previous account's settings?",
            message: [
              "Removes",
              `• ${words.settings}`,
              `• ${words.signIns}`,
              "• Changes made only on this computer by the previous account",
              "",
              "Keeps",
              "• Your projects and their files",
            ].join("\n"),
            action: "Remove",
            onConfirm: () => void remove(),
          })
        }
      />
    </Group>
  );
}

/** Finished and failed updates leave the page once seen. */
function useCompletion(view: FleetUpdateView | null) {
  const kind = view?.kind === "unknown" ? view.lastKnownKind : view?.kind;
  const collapses = kind === "complete" || kind === "finalizing-record";
  const attemptId =
    view !== null && (collapses || kind === "failed") ? view.attemptId : null;
  const dismissed = useHostUpdateBannerStore(
    (state) =>
      attemptId !== null &&
      state.landingDismissedAttemptIds.includes(attemptId),
  );
  const dismiss = useHostUpdateBannerStore(
    (state) => state.dismissLandingAttempt,
  );
  useEffect(() => {
    if (attemptId === null || dismissed || !collapses) return;
    const timer = setTimeout(
      () => dismiss(attemptId),
      HOST_UPDATE_COMPLETE_ACKNOWLEDGE_MS,
    );
    return () => clearTimeout(timer);
  }, [attemptId, dismissed, collapses, dismiss]);
  return {
    dismissed,
    dismiss: attemptId === null ? null : () => dismiss(attemptId),
  };
}

/**
 * What the page can do to finish the update that is waiting, as the
 * reference's operation card and update row offer it.
 */
export function useFinish(host: HostState, control: HostControl) {
  const { facts, updates, pending, park } = control;
  const restart = useRestart(host);
  const { offer } = updates;
  const askBound = (confirmation: BoundDispatchConfirmation) =>
    ask({
      title: boundDispatchTitle(confirmation),
      message: boundDispatchMessage(confirmation, host.name),
      action: boundDispatchForceLabel(confirmation),
      leave: "Defer",
      destructive: confirmation.intent !== "activate",
      onConfirm: () => updates.dispatch(confirmation, true),
    });
  const finish =
    offer === null || pending
      ? null
      : () => {
          const idle =
            !host.busy.busy && (offer.blockingSessionCount ?? 0) === 0;
          if (park !== null && idle) updates.dispatch(offer, false);
          else askBound({ ...offer, fromUpdateRow: park !== null });
        };
  const mayRestart =
    facts.statusLive &&
    control.mayWritePolicy &&
    host.supports("host.restart") &&
    !pending;
  const staged = facts.legacy?.stagedWait ?? null;
  const forceStaged =
    !facts.statusLive ||
    !control.mayWritePolicy ||
    updates.degrade !== null ||
    pending ||
    staged === null ||
    !updates.stagedOfferable
      ? null
      : () => {
          const message = forceUpdateMessage(
            host.name,
            staged.stagedVersion,
            facts.view?.blockingSessionCount ?? staged.blockingSessionCount,
          );
          ask({
            title: "Host is busy",
            message:
              updates.stagedConfirmation === null
                ? message
                : `${message}\n\n${updates.stagedConfirmation}`,
            action: "Force update",
            leave: "Defer",
            destructive: true,
            onConfirm: () =>
              updates.installForce(
                staged.stagedVersion,
                updates.stagedConfirmation !== null,
              ),
          });
        };
  return {
    askBound,
    finish,
    restart:
      offer?.intent === "activate"
        ? finish
        : mayRestart && facts.legacy?.activationDebt
          ? restart
          : null,
    forceUpdate: offer?.intent === "continue" ? finish : forceStaged,
    forceRestart:
      mayRestart && facts.legacy !== null && staged === null ? restart : null,
  };
}

function Operation({
  host,
  control,
  incarnation,
  onDoctor,
}: {
  host: HostState;
  control: HostControl;
  incarnation: string;
  onDoctor: () => void;
}) {
  const { facts, updates, park } = control;
  const { view } = facts;
  const completion = useCompletion(view);
  const finish = useFinish(host, control);
  const auto = deriveActivationAutoOpen({
    usable: host.phase === "usable",
    gateArmed: control.pending || updates.degrade !== null || updates.awaiting,
    supported: updates.canActivate,
    dispatch: facts.dispatch,
    incarnation,
    view,
  });
  const opened = useRef<string | null>(null);
  const { askBound } = finish;
  useEffect(() => {
    if (park !== null || auto === null || opened.current === auto.attemptId)
      return;
    opened.current = auto.attemptId;
    askBound({ ...auto, fromUpdateRow: false });
  });
  if (park !== null)
    return <UpdateRow host={host} control={control} finish={finish.finish} />;
  if (view === null || isQuietUpdateView(view) || completion.dismissed)
    return null;
  const forces = offersForceRestart(view);
  const cliFloorBlocked =
    updates.degrade === null &&
    updates.remedy !== null &&
    !(finish.forceUpdate !== null && forces) &&
    updates.floorFor(view.targetVersion);
  const copy = describeUpdateOperation({
    view,
    hostName: host.name,
    cliFloorBlocked,
    automaticActivation: matchesActivationPark(
      facts.statusLive && host.status.data !== null
        ? automaticActivationParkOf(host.status.data)
        : null,
      view,
    ),
  });
  const percent = operationProgressPercent(view);
  const measured = [
    operationProgressBytes(view),
    percent === null ? null : `${percent}%`,
  ].filter((part) => part !== null);
  return (
    <Group>
      <Row
        label={`${copy.primary}${copy.needsQualifiedMarker ? " (last known)" : ""}`}
        symbol={SYMBOLS[view.kind] ?? "arrow.down.circle"}
        detail={
          <View accessibilityLabel={copy.accessibleLabel} style={{ gap: 6 }}>
            {measured.length > 0 && <Measured text={measured.join(" · ")} />}
            {showsProgressBar(view) && <Progress percent={percent} />}
          </View>
        }
      />
      {finish.restart !== null && (
        <Row label="Restart" chevron={false} onPress={finish.restart} />
      )}
      {forces && finish.forceUpdate !== null && (
        <Row label="Force update…" destructive onPress={finish.forceUpdate} />
      )}
      {forces &&
        finish.forceUpdate === null &&
        finish.forceRestart !== null && (
          <Row
            label="Force restart…"
            destructive
            onPress={finish.forceRestart}
          />
        )}
      {cliFloorBlocked && (
        <Row label="Show installation help" onPress={onDoctor} />
      )}
      {completion.dismiss !== null && (
        <Row label="Dismiss" chevron={false} onPress={completion.dismiss} />
      )}
    </Group>
  );
}

const SYMBOLS: Partial<
  Record<
    FleetUpdateView["kind"],
    | "clock"
    | "exclamationmark.circle"
    | "checkmark.circle"
    | "questionmark.circle"
  >
> = {
  "waiting-for-work": "clock",
  "waiting-to-activate": "clock",
  failed: "exclamationmark.circle",
  complete: "checkmark.circle",
  unknown: "questionmark.circle",
};

function Measured({ text }: { text: string }) {
  const { colors } = useAppearance();
  return (
    <Text
      style={{
        color: colors.muted,
        fontSize: 13,
        fontVariant: ["tabular-nums"],
      }}
    >
      {text}
    </Text>
  );
}

function Progress({ percent }: { percent: number | null }) {
  const { colors } = useAppearance();
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={
        percent === null ? undefined : { min: 0, max: 100, now: percent }
      }
      style={{
        height: 4,
        borderRadius: 2,
        backgroundColor: colors.selected,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          width: `${percent ?? 0}%`,
          height: 4,
          borderRadius: 2,
          backgroundColor: colors.primary,
        }}
      />
    </View>
  );
}

/** An update the computer took by itself: what it runs and how to finish. */
export function UpdateRow({
  host,
  control,
  finish,
}: {
  host: HostState;
  control: HostControl;
  finish: (() => void) | null;
}) {
  const { facts, park, updates } = control;
  const running = host.status.data?.hostVersion ?? null;
  if (park === null || running === null) return null;
  const record =
    facts.legacy !== null && facts.installation.data?.status === "managed"
      ? facts.installation.data
      : null;
  const ready =
    park.phase === "waiting-to-activate" ||
    record?.stagedRecord?.version === park.targetVersion ||
    facts.legacy?.activationDebt?.installedVersion === park.targetVersion;
  const version =
    park.targetVersion === null ? "Update" : `v${park.targetVersion}`;
  const subject = host.option?.sandbox ? "sandbox" : "computer";
  return (
    <Group>
      <Row
        label={`${version} ${ready ? "ready" : "available"}`}
        detail={`This ${subject} is on v${running}. Restart it to install the update.`}
        symbol="arrow.down.circle"
      />
      <Row
        label="Restart"
        chevron={false}
        busy={updates.sending !== null}
        disabled={finish === null}
        onPress={finish ?? (() => undefined)}
      />
    </Group>
  );
}

function DrainGate({
  host,
  control,
}: {
  host: HostState;
  control: HostControl;
}) {
  const write = usePolicyWrite(host);
  const { settled, sessions, breakdown } = host.busy;
  const latest = useRef(settled);
  useEffect(() => {
    latest.current = settled;
  });
  if (
    host.item === null ||
    inFlightUpdateKind(control.facts.view) === "waiting-for-work"
  )
    return null;
  const offer = deriveUpdateAffordance({
    updateState: host.item.status.updateState,
    liveBusySessionCount: sessions,
    liveBusyBreakdown: breakdown,
  });
  if (offer.applyNowLabel === null) return null;
  const armed = settled;
  const words = (current: typeof settled) => ({
    targetMoved: false,
    countMoved:
      current.sessions === null || current.sessions !== armed.sessions,
    breakdownMoved: !sameBusyBreakdown(armed.breakdown, current.breakdown),
    armedCount: armed.sessions,
    currentCount: current.sessions,
    armedBreakdown: armed.breakdown,
    currentBreakdown: current.breakdown,
  });
  return (
    <Group
      footer={
        offer.waitingForSessionsLabel ??
        "Waiting for open sessions before applying."
      }
    >
      <Row
        label={offer.applyNowLabel}
        symbol="bolt"
        destructive
        busy={control.work.policy !== null}
        disabled={settled.sessions === null || !control.mayWritePolicy}
        onPress={() =>
          confirmDestructive({
            title: "Apply the update now?",
            message: describeApplyNowConfirmation(words(armed)),
            action: "Apply now",
            onConfirm() {
              // What it would end may have changed while the sheet was open.
              const now = words(latest.current);
              if (now.countMoved || now.breakdownMoved) {
                toast({ message: describeApplyNowConfirmation(now) });
                return;
              }
              void write({
                updatePolicy: undefined,
                desiredVersion: undefined,
                force: true,
              });
            },
          })
        }
      />
    </Group>
  );
}

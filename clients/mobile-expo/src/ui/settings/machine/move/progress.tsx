import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator } from "react-native";
import {
  unreachableNoticeTitle,
  vanishedNoticeTitle,
} from "@/components/settings/host-scope/host-scope-status";
import { DONE_CLOSE_DELAY_MS } from "@/components/settings/move/done-close-delay";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import {
  hostSettingsCardState,
  moveProgressText,
  moveStoppedText,
} from "@/components/settings/panels/host-overview-settings-card-model";
import { moveAwaitsConsent } from "@/lib/environment/move-in-progress";
import { useAppearance } from "../../../appearance";
import { Group, Note, Row, rpc, type Remote } from "../../controls";
import { useSettings } from "../../frame";
import { HostUnreachable } from "../access";
import { useCell } from "../cell";
import { placementCell } from "../hosts/live";
import {
  HOST_DETAILS_TITLE,
  HostSettingsDetails,
  useHostSubject,
} from "../hosts/settings-details";
import type { HostState } from "../hosts/state";
import { useFleet } from "../inventory";
import { refreshAfterMove, type MovesState } from "./moves";
import { Hero, Notice, SIDE_SYMBOLS, Step, useKeptRemote } from "./parts";
import {
  completedMoveCount,
  computerOnDestination,
  laterMove,
  laterMoveVerdict,
  moveSettled,
  type MoveStatus,
  type MoveTarget,
} from "./reference/progress";
import { useStoppedMove } from "./stopped";

const COUNT_READ_MS = 500;
const BINDING_READ_MS = 2_000;

/** What is known of the followed move once its send has been answered. */
function answeredTarget(target: MoveTarget, state: MovesState) {
  const { commit } = target;
  const end = state.ended.get(target.hostId);
  if (commit === null || end?.acceptanceId !== commit.acceptanceId)
    return { target, landed: false, dropped: false };
  const { result } = end;
  if (typeof result === "string")
    return {
      target,
      landed: result === "landed",
      dropped: result === "dropped",
    };
  return {
    target: {
      ...target,
      commit: { ...commit, generation: result.committed, known: true },
    },
    landed: false,
    dropped: false,
  };
}

/** Whether a computer past this move's commit is still where it went. */
function useLaterMove(
  remote: Remote | null,
  target: MoveTarget,
  status: MoveStatus | null,
): "none" | "waiting" | "matched" | "displaced" {
  const later = status === null ? "none" : laterMove(target, status);
  const generation = typeof later === "string" ? null : later.generation;
  const [answer, setAnswer] = useState<{
    readonly generation: number;
    readonly verdict: "matched" | "displaced";
  } | null>(null);
  const latest = useRef(target);
  useEffect(() => {
    latest.current = target;
  });
  useEffect(() => {
    if (generation === null || remote === null) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const read = async () => {
      const binding = await rpc(remote, "environment.host.read", {}).catch(
        () => null,
      );
      if (stopped) return;
      const verdict =
        binding === null
          ? "waiting"
          : laterMoveVerdict(latest.current, generation, binding);
      if (verdict === "waiting")
        timer = setTimeout(() => void read(), BINDING_READ_MS);
      else setAnswer({ generation, verdict });
    };
    void read();
    return () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [remote, generation]);
  if (typeof later === "string") return later;
  return answer?.generation === later.generation ? answer.verdict : "waiting";
}

/** Follows one move to its end, and offers Retry when it stops. */
export function Progress({
  host,
  target: opened,
  state,
  onAsksAgain,
  onClose,
}: {
  host: HostState;
  target: MoveTarget;
  state: MovesState;
  /** The computer waits for the person to confirm the move once more. */
  onAsksAgain: () => void;
  onClose: () => void;
}) {
  const { back, present } = useSettings();
  const fleet = useFleet();
  const remote = useKeptRemote(host.remote);
  const served =
    remote !== null && host.supports("environment.status") ? remote : null;
  // Only what the computer says from now on counts, so this view reads anew.
  const cell = useMemo(
    () => (served === null ? null : placementCell(served)),
    [served],
  );
  const reading = useCell(cell);
  const { data } = reading;
  const { target, landed, dropped } = answeredTarget(opened, state);
  const { commit, destinationKind, destinationLabel, hostId, hostName } =
    target;
  const card = data === null ? null : hostSettingsCardState(data);
  const onDestination = data !== null && computerOnDestination(data, target);
  const later = useLaterMove(served, target, data);
  const finishedNow =
    landed ||
    later === "matched" ||
    (later === "none" &&
      commit?.known !== false &&
      onDestination &&
      card !== null &&
      moveSettled(card, data));
  const [finished, setFinished] = useState(false);
  if (finishedNow && !finished) setFinished(true);
  const over = !finished && (dropped || later === "displaced");

  useEffect(() => {
    if (over) onClose();
  }, [over, onClose]);
  useEffect(() => {
    if (!finished) return;
    void refreshAfterMove(fleet, hostId);
    const timer = setTimeout(onClose, DONE_CLOSE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [finished, fleet, hostId, onClose]);

  const count =
    destinationKind === "personal"
      ? (target.movedCount ?? (data === null ? null : completedMoveCount(data)))
      : null;
  // The computer may count what it moved just after it says it is done.
  const counting = finished && destinationKind === "personal" && count === null;
  useEffect(() => {
    if (!counting || cell === null) return;
    const timer = setInterval(() => void cell.refresh(), COUNT_READ_MS);
    return () => clearInterval(timer);
  }, [counting, cell]);

  const began = useRef(false);
  const kind = card?.kind ?? null;
  const asks = data !== null && moveAwaitsConsent(data);
  useEffect(() => {
    if (commit !== null || destinationKind !== "personal") return;
    if (kind === "moving" || kind === "move_stopped") began.current = true;
    else if (
      (kind === "local" || kind === "other") &&
      began.current &&
      !finished &&
      !onDestination
    ) {
      if (asks) onAsksAgain();
      else onClose();
    }
  }, [
    commit,
    destinationKind,
    kind,
    asks,
    finished,
    onDestination,
    onAsksAgain,
    onClose,
  ]);

  const close = { label: "Close", onPress: onClose } as const;
  if (finished)
    return (
      <Step
        title=""
        leave={{ label: "Done", onPress: onClose }}
        locked={false}
        main={{
          label: "Done",
          busy: false,
          disabled: false,
          onPress: onClose,
        }}
        problem={null}
      >
        <Hero
          symbol="checkmark.circle.fill"
          title={`${hostName} is on ${destinationLabel}`}
          detail={
            destinationKind === "local"
              ? "It uses its own settings from now. This closes by itself."
              : `It uses ${destinationLabel}'s settings from now. This closes by itself.`
          }
        />
        {count !== null && count > 0 && (
          <Notice tone="plain">
            {`${String(count)} of ${String(count)} items applied`}
          </Notice>
        )}
      </Step>
    );

  const listed = fleet.hosts.getSnapshot().data;
  const vanished =
    listed !== null && !listed.some((row) => row.hostId === hostId);
  const offline = host.phase === "offline";
  if (vanished || (offline && commit === null))
    return (
      <Step
        title={`Move ${hostName}`}
        leave={close}
        locked={false}
        main={null}
        problem={null}
      >
        {vanished ? (
          <Notice tone="warning">{vanishedNoticeTitle(hostName)}</Notice>
        ) : (
          <HostUnreachable target={host.target} />
        )}
      </Step>
    );

  const cantReach = offline ? unreachableNoticeTitle({ name: hostName }) : null;
  const onOwnSettings =
    destinationKind !== "local" &&
    !reading.failed &&
    cantReach === null &&
    data !== null &&
    localRowCohort(data).kind === "local";
  if (card?.kind === "move_stopped" && data !== null)
    return (
      <Stopped
        remote={served}
        target={target}
        status={data}
        text={moveStoppedText(card.reason, card.left)}
        cantReach={cantReach}
        onOwnSettings={onOwnSettings}
        reread={reading.refresh}
        onClose={onClose}
      />
    );
  const owed =
    card?.kind === "moving" && data !== null && data.pendingUploads.length > 0
      ? card
      : null;
  return (
    <Step title="" leave={close} locked={false} main={null} problem={null}>
      <Hero
        symbol={SIDE_SYMBOLS[destinationKind]}
        title={`Moving ${hostName} to ${destinationLabel}`}
        detail={
          destinationKind === "local"
            ? null
            : moveProgressText(
                owed?.applied ?? 0,
                owed?.total ?? 0,
                destinationLabel,
              )
        }
      />
      <Working />
      {cantReach !== null && <Notice tone="warning">{cantReach}</Notice>}
      {onOwnSettings && (
        <Note>
          This computer keeps its own settings until the move finishes.
        </Note>
      )}
      {data !== null && (
        <Group>
          <Row
            label="Details"
            symbol="info.circle"
            onPress={() =>
              present({
                title: HOST_DETAILS_TITLE,
                detents: [1],
                body: (
                  <HostSettingsDetails
                    hostId={hostId}
                    name={hostName}
                    onHost={() => {
                      back();
                      onClose();
                    }}
                  />
                ),
              })
            }
          />
        </Group>
      )}
    </Step>
  );
}

function Working() {
  const { colors } = useAppearance();
  return <ActivityIndicator size="large" color={colors.muted} />;
}

function Stopped({
  remote,
  target,
  status,
  text,
  cantReach,
  onOwnSettings,
  reread,
  onClose,
}: {
  remote: Remote | null;
  target: MoveTarget;
  status: MoveStatus;
  text: string;
  cantReach: string | null;
  onOwnSettings: boolean;
  reread: () => Promise<void>;
  onClose: () => void;
}) {
  const subject = useHostSubject(target.hostId, remote);
  const { retry, retrying, share, exporting } = useStoppedMove({
    remote,
    subject,
    reread,
  });
  return (
    <Step
      title=""
      leave={{ label: "Close", onPress: onClose }}
      locked={false}
      main={
        retry === null
          ? null
          : {
              label: "Retry",
              busy: retrying,
              disabled: false,
              onPress: retry,
            }
      }
      problem={null}
    >
      <Hero
        symbol="exclamationmark.triangle"
        title={`Moving ${target.hostName} to ${target.destinationLabel}`}
        detail={text}
      />
      {cantReach !== null && <Notice tone="warning">{cantReach}</Notice>}
      {remote !== null && (
        <Group
          footer={
            onOwnSettings
              ? "This computer is still on its own settings. Retry applies nothing twice."
              : "Retry applies nothing twice."
          }
        >
          <Row
            label="Export diagnostics"
            symbol="square.and.arrow.up"
            chevron={false}
            busy={exporting}
            onPress={() => share(status, HOST_DETAILS_TITLE)}
          />
        </Group>
      )}
    </Step>
  );
}

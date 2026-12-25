import { type ReactNode, useState } from "react";
import { REASON_ELIGIBLE_RUNGS } from "@traycer/protocol/host/fallback-policy";
import type { LastFailedAttempt } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  failedTurnSwitchOffered,
  failedTurnSwitchSeed,
  type ManualAction,
  recordFailedTurnRefusal,
  refusalForAttempt,
  refusalLeaves,
  useFailedTurnRefusal,
  useHoldFailedTurnRefusal,
} from "@/components/chat/fallback/failed-turn-actions";
import {
  describeManualRungRefusal,
  describeWaitDisposition,
  RECONNECTING_LABEL,
  SWITCH_LABEL,
} from "@/components/chat/fallback/fallback-copy";
import { fallbackComposerCardVisible } from "@/components/chat/fallback/fallback-state";
import { formatWaitTime, useSampledNow } from "@/lib/relative-time";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { call, remoteOf } from "../../../../live/directory/rpc";
import { toast } from "../../../parts";
import { titleKind } from "../../composer/access";
import { hostOf } from "../../pickers/catalog";
import { useTranscript } from "../context";
import { Buttons, CardButton, commit, refused, Why } from "./kit";
import { useRouteChooser } from "./RouteChooser";
import { useChatState, useSession } from "./session";

/** What the person can do about the turn that failed last. */
export function Recovery({ turnId }: { turnId: string }) {
  const session = useSession();
  const attempt = useChatState(
    session,
    (state) => state.lastFailedAttempt,
    undefined,
  );
  const standing = useChatState(session, standingOf, "reconnecting");
  // The routing card above the message field then has the actions.
  const routed = useChatState(
    session,
    (state) => fallbackComposerCardVisible(state.pendingFallback),
    false,
  );
  return attempt?.turnId !== turnId ||
    routed ||
    standing === "viewer" ? null : (
    <Actions attempt={attempt} reconnecting={standing === "reconnecting"} />
  );
}

function standingOf({ access, connectionStatus }: ChatSessionState) {
  if (access !== null && !access.canAct) return "viewer";
  return access !== null && connectionStatus === "open"
    ? "act"
    : "reconnecting";
}

const forUsage: readonly ManualAction[] = ["switch", "wait", "retry"];
const forOthers: readonly ManualAction[] = ["retry", "switch", "wait"];

function Actions({
  attempt,
  reconnecting,
}: {
  attempt: LastFailedAttempt;
  reconnecting: boolean;
}) {
  const { computer, taskId, chat } = useTranscript();
  const choose = useRouteChooser();
  const now = useSampledNow();
  const settings = useChatState(
    useSession(),
    (state) => state.chat?.settings ?? null,
    null,
  );
  const [busy, setBusy] = useState<ManualAction | null>(null);
  const { turnId, userMessageId, failure, eligibleRungs } = attempt;
  const { reason, resetsAt } = failure;
  const place = { hostId: hostOf(computer.remote), chatId: chat.id };
  const refusal = refusalForAttempt(useFailedTurnRefusal(place), attempt);
  useHoldFailedTurnRefusal(place, turnId);

  const act = (action: "retry" | "wait") => {
    const rung = action === "retry" ? "retry" : "wait_once";
    commit();
    setBusy(action);
    recordFailedTurnRefusal(place, turnId, null);
    Promise.resolve()
      .then(() =>
        call(
          remoteOf(computer),
          "chat.fallback.runManualRung",
          {
            epicId: taskId,
            chatId: chat.id,
            rung,
            target: null,
            userMessageId,
            turnId,
          },
          null,
        ),
      )
      .then(({ outcome, detail }) => {
        const copy = describeManualRungRefusal({
          outcome,
          detail,
          rung,
          hostLabel: computer.name,
          chatKind: titleKind(chat),
        });
        if (copy === null) return;
        refused();
        recordFailedTurnRefusal(place, turnId, copy);
      })
      .catch(() => {
        refused();
        toast({ message: "Couldn’t retry this message.", tone: "error" });
      })
      .finally(() => setBusy(null));
  };

  const seed = failedTurnSwitchSeed(attempt, settings);
  const leaves = refusalLeaves(refusal);
  const resumesAt = attempt.waitResumesAt ?? resetsAt;
  const offered: Record<ManualAction, ButtonOf | null> = {
    retry:
      eligibleRungs.includes("retry") && leaves.retry
        ? { label: "Retry", press: () => act("retry") }
        : null,
    wait:
      eligibleRungs.includes("wait_once") &&
      resumesAt !== undefined &&
      leaves.wait
        ? {
            label: `Wait until ${formatWaitTime(resumesAt, now)}`,
            press: () => act("wait"),
          }
        : null,
    switch:
      seed !== null &&
      failedTurnSwitchOffered({ attempt, refusal, seedTuple: seed })
        ? {
            label: SWITCH_LABEL,
            press: () => choose({ kind: "failed-turn", attempt, seed }),
          }
        : null,
  };
  const order =
    reason === "rate_limit" || reason === "billing" ? forUsage : forOthers;
  const [main, ...others] = order.flatMap((action, index): ReactNode => {
    const button = offered[action];
    return button === null
      ? []
      : [
          <CardButton
            key={action}
            {...button}
            look={
              order.slice(0, index).some((before) => offered[before] !== null)
                ? "secondary"
                : "primary"
            }
            symbol={null}
            busy={busy === action}
            disabled={reconnecting || busy !== null}
          />,
        ];
  });
  const wait = REASON_ELIGIBLE_RUNGS[reason].includes("wait")
    ? describeWaitDisposition(
        attempt.waitDisposition,
        resetsAt === undefined ? null : formatWaitTime(resetsAt, now),
      )
    : null;
  return (
    <>
      {wait === null ? null : <Why>{wait}</Why>}
      {main === undefined ? null : (
        <Buttons main={main} others={others.length === 0 ? null : others} />
      )}
      {reconnecting && main !== undefined ? (
        <Why>{RECONNECTING_LABEL}</Why>
      ) : null}
      {refusal === null || refusal.text === null ? null : (
        <Why>{refusal.text}</Why>
      )}
    </>
  );
}

interface ButtonOf {
  readonly label: string;
  readonly press: () => void;
}

import { useMemo } from "react";
import { Alert } from "react-native";
import type {
  ChatActiveTurn,
  OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { decideSteerSettings } from "@/lib/chats/decide-steer-settings";
import type {
  ChatSessionState,
  SteerRestartRefusal,
} from "@/stores/chats/chat-session-store";
import { queueItemsInFlight } from "@/stores/chats/queue-edit-custody";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ChatSession } from "../../../client";
import { toast } from "../../parts";
import { useChatState } from "../segments/cards/session";
import { mayAct } from "./access";
import { askToEndTurn, type Restart } from "./steer";

/** What a tap on a message's "Waiting" offers. */
export interface WaitingOffer {
  /** What VoiceOver calls it. */
  readonly label: string;
  /** It is on its way already, so a tap does nothing. */
  readonly pending: boolean;
  readonly open: () => void;
}

interface Sent {
  readonly queueItemId: string;
  readonly turnId: string;
  readonly itemUpdatedAt: number;
}

/** The Send now taps of one chat, by the action that carried each. */
interface Asker {
  readonly initiatorId: string;
  readonly sent: Map<string, Sent>;
}

const askers = new WeakMap<ChatSession, Asker>();

function askerOf(session: ChatSession): Asker {
  const known = askers.get(session);
  if (known !== undefined) return known;
  const asker = {
    initiatorId: `waiting-send:${globalThis.crypto.randomUUID()}`,
    sent: new Map<string, Sent>(),
  };
  askers.set(session, asker);
  return asker;
}

function waitingItem(
  state: ChatSessionState,
  queueItemId: string,
): OpenChatQueuedPromptItem | null {
  const item = state.queue.items.find(
    (candidate) => candidate.queueItemId === queueItemId,
  );
  return item?.kind === "prompt" &&
    item.delivery === "next_turn" &&
    (item.status === "pending" || item.status === "fallback")
    ? item
    : null;
}

/**
 * The computer's refusals of a Send now for this message: the one that still
 * speaks for it and the turn that runs, and those that no longer do.
 */
function refusalsOf(
  state: ChatSessionState,
  { initiatorId, sent }: Asker,
  queueItemId: string,
) {
  const turnId = state.activeTurn?.turnId ?? null;
  const item = waitingItem(state, queueItemId);
  let current: SteerRestartRefusal | null = null;
  const stale: SteerRestartRefusal[] = [];
  for (const refusal of state.steerRestartRefusals) {
    if (
      refusal.initiatorId !== initiatorId ||
      refusal.queueItemId !== queueItemId
    )
      continue;
    const send = sent.get(refusal.clientActionId);
    const holds =
      send !== undefined &&
      turnId !== null &&
      refusal.turnId === turnId &&
      send.turnId === turnId &&
      item?.updatedAt === send.itemUpdatedAt;
    if (!holds) stale.push(refusal);
    else {
      if (current !== null) stale.push(current);
      current = refusal;
    }
  }
  return { current, stale };
}

/** What has to end for the message to go now. Null when it may just be sent. */
function restartFor(
  turn: ChatActiveTurn,
  item: OpenChatQueuedPromptItem,
  refusal: SteerRestartRefusal | null,
): Restart | null {
  const decision = decideSteerSettings(turn, item.settings);
  const differs =
    decision.kind === "interrupt_restart"
      ? { changed: decision.changed, agentSwitch: decision.agentSwitch }
      : null;
  if (refusal !== null)
    return {
      reasons: refusal.reasons,
      ...(differs !== null && refusal.reasons.includes("settings")
        ? differs
        : { changed: [], agentSwitch: null }),
    };
  if (differs !== null) return { reasons: ["settings"], ...differs };
  return turn.sameTurnSteeringSupported
    ? null
    : { reasons: ["harness"], changed: [], agentSwitch: null };
}

/** The turn and the message as they are now, or null when neither can be asked about. */
function questionOf(
  state: ChatSessionState,
  asker: Asker,
  queueItemId: string,
) {
  const turn = state.activeTurn;
  const item = waitingItem(state, queueItemId);
  if (
    turn === null ||
    turn.status === "stopping" ||
    item === null ||
    !mayAct(state)
  )
    return null;
  const { current, stale } = refusalsOf(state, asker, queueItemId);
  return {
    turnId: turn.turnId,
    item,
    refusal: current,
    stale,
    restart: restartFor(turn, item, current),
  };
}

const inFlight = (state: ChatSessionState, queueItemId: string) =>
  queueItemsInFlight(state.pendingActions).has(queueItemId);

function openQuestion(session: ChatSession, queueItemId: string, noun: string) {
  const { store } = session;
  const asker = askerOf(session);
  const state = store.getState();
  if (inFlight(state, queueItemId)) return;
  const question = questionOf(state, asker, queueItemId);
  if (question === null) return;
  const { item, turnId, refusal, restart } = question;
  for (const { clientActionId } of question.stale) {
    state.takeSteerRestartRefusal(clientActionId, null);
    asker.sent.delete(clientActionId);
  }
  const send = () => {
    const now = store.getState();
    // The answer is about the turn and the message that were asked about.
    if (
      now.activeTurn?.turnId !== turnId ||
      waitingItem(now, queueItemId)?.updatedAt !== item.updatedAt ||
      inFlight(now, queueItemId)
    )
      return;
    if (!mayAct(now))
      return toast({
        message: "Reconnecting to the host — sending is paused",
        tone: "error",
      });
    const actionId = now.queueSteerNow(queueItemId, null, restart !== null, {
      initiatorId: asker.initiatorId,
      editSettings: null,
    });
    if (actionId === null) return;
    if (refusal !== null) {
      now.takeSteerRestartRefusal(refusal.clientActionId, null);
      asker.sent.delete(refusal.clientActionId);
    }
    if (restart === null)
      asker.sent.set(actionId, {
        queueItemId,
        turnId,
        itemUpdatedAt: item.updatedAt,
      });
  };
  if (restart !== null) {
    if (useSettingsStore.getState().askBeforeEndingTurn)
      askToEndTurn(restart, noun, send, () => undefined);
    else send();
    return;
  }
  Alert.alert(
    "Send now?",
    [
      item.fallbackReason ?? "This message is queued for the next turn.",
      "Try sending it during this turn instead?",
      ...(state.queuedSteerRestartConfirmationSupported()
        ? []
        : ["Sending now may end the current turn."]),
    ].join(" "),
    [
      { text: "Wait", style: "cancel" },
      { text: "Send now", onPress: send },
    ],
  );
}

/**
 * What a tap on the "Waiting" under a person's message does. Null while it can
 * only wait, when the word is plain text.
 */
export function useWaitingOffer(
  session: ChatSession | null,
  queueItemId: string | null,
  noun: string,
): WaitingOffer | null {
  const offer = useChatState(
    session,
    (state) => {
      if (session === null || queueItemId === null) return null;
      const question = questionOf(state, askerOf(session), queueItemId);
      if (question === null) return null;
      const step = question.restart === null ? "send" : "end";
      return inFlight(state, queueItemId) ? `${step}, pending` : step;
    },
    null,
  );
  return useMemo(
    () =>
      offer === null || session === null || queueItemId === null
        ? null
        : {
            label: offer.startsWith("send")
              ? "Waiting. Send now"
              : "Waiting. End the turn and send",
            pending: offer.endsWith("pending"),
            open: () => openQuestion(session, queueItemId, noun),
          },
    [offer, session, queueItemId, noun],
  );
}

import type { StoreApi } from "zustand";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  harnessHonorsPermissionMode,
  type HarnessOption,
  type ProviderId,
} from "@/components/home/data/landing-options";
import { chatRunSettingsSeedKey } from "@/lib/composer/chat-run-settings";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { isOptimisticQueuedItem } from "@/stores/chats/optimistic-queue";
import {
  agentOf,
  readKeptPicks,
  sameAgent,
  useKeptPicksStore,
  withPick,
  type KeptAgent,
  type KeptPicks,
  type KeptPicksChat,
} from "@/stores/composer/kept-picks-store";
import {
  holdsMessageForChat,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";

interface KeptPicksSettlement {
  readonly session: StoreApi<ChatSessionState>;
  readonly chat: KeptPicksChat;
  /** `null` until the host has said which modes its providers know. */
  readonly knowsAuto: () => ((harnessId: ProviderId) => boolean | null) | null;
  /** Resolves with the settings the host took, or `null`. */
  readonly writeSettings: (
    settings: ChatRunSettings,
  ) => Promise<ChatRunSettings | null>;
  /** Whether nothing in the chat is left on Full access against a kept Auto. */
  readonly onSettled: (settled: boolean) => void;
}

/**
 * Ends each kept pick once the chat itself has it, and puts a kept Auto in
 * force: on the chat's settings, on its waiting messages and on the turn that
 * runs. A refused write is tried again on a new connection or for a new turn.
 * Full access is never written here: it needs the person's press.
 */
export function settleKeptPicks(input: KeptPicksSettlement): {
  readonly step: () => void;
  readonly dispose: () => void;
} {
  const { session, chat, writeSettings } = input;
  let stepping = false;
  let disposed = false;
  let writing = false;
  let refusedWrite: string | null = null;
  // The host sends no snapshot for a settings write, so its answer stands for
  // the chat's settings until the next snapshot.
  let written: {
    readonly over: ChatSessionState["chat"];
    readonly settings: ChatRunSettings;
  } | null = null;
  const askedItems = new Set<string>();
  let turn: {
    readonly turnId: string;
    readonly epoch: number;
    readonly actionId: string;
    readonly accepted: boolean;
  } | null = null;

  const chatSettings = (state: ChatSessionState): ChatRunSettings | null =>
    written !== null && written.over === state.chat
      ? written.settings
      : (state.chat?.settings ?? null);

  const settingsOnAuto = (
    state: ChatSessionState,
    target: (settings: ChatRunSettings) => ChatRunSettings | null,
    knowsAuto: (harnessId: ProviderId) => boolean | null,
  ): boolean => {
    const own = chatSettings(state);
    const next = own === null ? null : target(own);
    if (next === null) {
      // On full access with an unlisted provider: wait for the catalog.
      return (
        own === null ||
        own.permissionMode !== "full_access" ||
        knowsAuto(own.harnessId) !== null
      );
    }
    const attempt = JSON.stringify([
      state.connectionEpoch,
      state.activeTurn?.turnId ?? null,
      chatRunSettingsSeedKey(next),
    ]);
    // A message on its way makes its own settings the chat's: the full set is
    // built from what the chat has after it.
    if (writing || attempt === refusedWrite || sendUnanswered(state))
      return false;
    writing = true;
    const over = state.chat;
    const overAgent = own === null ? null : agentOf(own);
    void writeSettings(next).then((settings) => {
      writing = false;
      if (disposed) return;
      if (settings === null) {
        refusedWrite = attempt;
      } else {
        written = { over, settings };
        const current = session.getState().currentComposerSettings;
        if (
          current !== null &&
          overAgent !== null &&
          sameAgent(overAgent, agentOf(current)) &&
          current.permissionMode === "full_access"
        ) {
          session.getState().setCurrentComposerSettings(settings);
        }
      }
      step();
    });
    return false;
  };

  const queueOnAuto = (
    state: ChatSessionState,
    target: (settings: ChatRunSettings) => ChatRunSettings | null,
    knowsAuto: (harnessId: ProviderId) => boolean | null,
  ): boolean => {
    let onAuto = true;
    for (const item of state.queue.items) {
      if (
        item.kind !== "prompt" ||
        item.sender.type === "agent" ||
        item.status !== "pending"
      )
        continue;
      const next = target(item.settings);
      if (next === null) {
        if (
          item.settings.permissionMode === "full_access" &&
          knowsAuto(item.settings.harnessId) === null
        )
          onAuto = false;
        continue;
      }
      onAuto = false;
      const attempt = JSON.stringify([
        state.connectionEpoch,
        item.queueItemId,
        item.updatedAt,
      ]);
      if (isOptimisticQueuedItem(item) || askedItems.has(attempt)) continue;
      askedItems.add(attempt);
      state.queueSettingsUpdate(item.queueItemId, next);
    }
    return onAuto;
  };

  // Nothing the host sends says which mode a turn runs in, so each turn is
  // told, once it names its provider: Auto on one that lacks it fails the turn.
  const turnOnAuto = (
    state: ChatSessionState,
    knowsAuto: (harnessId: ProviderId) => boolean | null,
  ): boolean => {
    const { activeTurn } = state;
    if (activeTurn === null) return state.turnInProgress !== true;
    const knows = knowsAuto(activeTurn.harnessId);
    if (knows === null) return false;
    if (!knows) return true;
    if (turn !== null && turn.turnId === activeTurn.turnId) {
      if (
        !turn.accepted &&
        Object.hasOwn(state.acceptedActions, turn.actionId)
      ) {
        turn = { ...turn, accepted: true };
      }
      if (turn.accepted) return true;
      if (turn.epoch === state.connectionEpoch) return false;
    }
    const actionId = state.updateActivePermissionMode("auto");
    if (actionId !== null) {
      turn = {
        turnId: activeTurn.turnId,
        epoch: state.connectionEpoch,
        actionId,
        accepted: false,
      };
    }
    return false;
  };

  const settle = (): boolean => {
    const state = session.getState();
    const found = readKeptPicks(chat);
    if (found === null) return true;
    if (state.snapshotLoaded && state.access !== null && !state.access.canAct) {
      const store = useKeptPicksStore.getState();
      if (found.agent !== null) store.end(chat, "agent");
      if (found.permissionMode !== null) store.end(chat, "permissionMode");
      return true;
    }
    if (!answersNow(state)) return false;
    const kept = noteShownMessage(state, chat, found);
    const messageWaits = messageOnItsWay(
      usePendingSandboxSendStore.getState().sends,
      chat,
      kept,
    );
    if (kept.permissionMode !== "auto") {
      if (!messageWaits) endWhatTheChatHas(chatSettings(state), chat, kept);
      return !messageWaits;
    }
    const knowsAuto = input.knowsAuto();
    if (
      knowsAuto === null ||
      state.autoPermissionModeProtocolSupported !== true
    )
      return false;
    const target = (settings: ChatRunSettings): ChatRunSettings | null =>
      autoInPlaceOf(settings, kept.agent, knowsAuto);
    const settled = [
      settingsOnAuto(state, target, knowsAuto),
      queueOnAuto(state, target, knowsAuto),
      turnOnAuto(state, knowsAuto),
    ].every(Boolean);
    if (!messageWaits) {
      endWhatTheChatHas(chatSettings(state), chat, kept);
      if (settled && !turnOnItsWay(state))
        useKeptPicksStore.getState().end(chat, "permissionMode");
    }
    return settled && !messageWaits;
  };

  const step = (): void => {
    if (stepping || disposed) return;
    // The actions below publish the session's state before they return.
    stepping = true;
    try {
      input.onSettled(settle());
    } finally {
      stepping = false;
    }
  };

  const unsubscribes = [
    session.subscribe(step),
    useKeptPicksStore.subscribe(step),
    usePendingSandboxSendStore.subscribe(step),
  ];
  return {
    step,
    dispose: () => {
      disposed = true;
      for (const unsubscribe of unsubscribes) unsubscribe();
    },
  };
}

/**
 * `settings` on Auto, or `null` when they are not on Full access or stay on a
 * provider that does not know Auto. The kept agent goes in only when the host
 * lists it and its provider knows Auto.
 */
function autoInPlaceOf(
  settings: ChatRunSettings,
  agent: KeptAgent | null,
  knowsAuto: (harnessId: ProviderId) => boolean | null,
): ChatRunSettings | null {
  if (settings.permissionMode !== "full_access") return null;
  const picked =
    agent !== null &&
    agent.model.length > 0 &&
    knowsAuto(agent.harnessId) === true
      ? agent
      : null;
  const next = withPick(settings, { agent: picked, permissionMode: "auto" });
  return knowsAuto(next.harnessId) === true ? next : null;
}

function endWhatTheChatHas(
  own: ChatRunSettings | null,
  chat: KeptPicksChat,
  kept: KeptPicks,
): void {
  if (own === null) return;
  const { end } = useKeptPicksStore.getState();
  if (kept.agent !== null) {
    if (sameAgent(kept.agent, own)) {
      end(chat, "agent");
    } else if (
      kept.replaced.agent !== null &&
      !sameAgent(kept.replaced.agent, agentOf(own))
    ) {
      end(chat, "agent");
    }
  }
  if (
    kept.permissionMode === "full_access" &&
    own.permissionMode === "full_access"
  )
    end(chat, "permissionMode");
}

/** `null` for a provider the host has not listed. */
export function providerKnowsAuto(
  harnesses: ReadonlyArray<
    Pick<HarnessOption, "id" | "supportedPermissionModes">
  >,
  harnessId: ProviderId,
): boolean | null {
  const row = harnesses.find((harness) => harness.id === harnessId);
  return row === undefined
    ? null
    : harnessHonorsPermissionMode(row.supportedPermissionModes, "auto");
}

/** A message held for the chat, or taken by its host and not shown there yet. */
export function messageOnItsWay(
  sends: Readonly<Record<string, PendingSandboxSend>>,
  chat: KeptPicksChat,
  kept: KeptPicks,
): boolean {
  return kept.sentMessage?.shown === false || holdsMessageForChat(sends, chat);
}

function noteShownMessage(
  state: ChatSessionState,
  chat: KeptPicksChat,
  kept: KeptPicks,
): KeptPicks {
  const { sentMessage } = kept;
  if (sentMessage === null || sentMessage.shown) return kept;
  if (chatShowsMessage(state, sentMessage.messageId)) {
    useKeptPicksStore.getState().messageShown(chat);
    return { ...kept, sentMessage: { ...sentMessage, shown: true } };
  }
  if (
    state.snapshotLoaded &&
    state.messageDelivery !== null &&
    state.messageDelivery.messageId !== sentMessage.messageId
  ) {
    useKeptPicksStore.getState().messageShown(chat);
    return { ...kept, sentMessage: { ...sentMessage, shown: true } };
  }
  return kept;
}

/** As a message whose turn has started, or in the queue. */
function chatShowsMessage(state: ChatSessionState, messageId: string): boolean {
  if (
    state.queue.items.some(
      (item) =>
        item.kind === "prompt" &&
        item.messageId === messageId &&
        !isOptimisticQueuedItem(item),
    )
  )
    return true;
  return state.messageDelivery?.messageId === messageId
    ? !beingPrepared(state)
    : state.messages.some((message) => message.messageId === messageId);
}

function beingPrepared(state: ChatSessionState): boolean {
  const phase = state.messageDelivery?.state.phase;
  return phase === "pending" || phase === "preparing";
}

/** A turn that will start with settings it already took. */
function turnOnItsWay(state: ChatSessionState): boolean {
  return (
    sendUnanswered(state) ||
    beingPrepared(state) ||
    (state.turnInProgress === true && state.activeTurn === null)
  );
}

function sendUnanswered(state: ChatSessionState): boolean {
  return Object.values(state.pendingActions).some(
    (action) => action.action === "send",
  );
}

/** The host's own snapshot of this connection is in, and it takes actions. */
function answersNow(state: ChatSessionState): boolean {
  return (
    state.connectionStatus === "open" &&
    state.snapshotLoaded &&
    state.transcriptBaselineEpoch === state.connectionEpoch &&
    state.access?.canAct === true
  );
}

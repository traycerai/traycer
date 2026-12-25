import type { StoreApi } from "zustand";
import {
  CHAT_SET_ASIDE_CODE,
  type ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { UserMessage } from "@traycer/protocol/persistence/epic/schemas";
import {
  harnessHonorsPermissionMode,
  type HarnessOption,
  type ProviderId,
} from "@/components/home/data/landing-options";
import { chatRunSettingsSeedKey } from "@/lib/composer/chat-run-settings";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { isOptimisticQueuedItem } from "@/stores/chats/optimistic-queue";
import {
  messageParked,
  readKeptPicks,
  sameAgent,
  useKeptPicksStore,
  type KeptPicks,
  type KeptPicksChat,
  type KeptPicksSentMessage,
} from "@/stores/composer/kept-picks-store";
import {
  holdsMessageForChat,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";

/**
 * Where a kept Auto stands: `settled` once nothing in the chat is left on Full
 * access against it, `lacks` where the chat's own agent knows no Auto.
 */
export type KeptAutoState = "settled" | "waits" | "lacks";

interface KeptPicksSettlement {
  readonly session: StoreApi<ChatSessionState>;
  readonly chat: KeptPicksChat;
  /** `null` until the host has said which modes its providers know. */
  readonly knowsAuto: () => ((harnessId: ProviderId) => boolean | null) | null;
  /** Resolves with the settings the host took, or `null`. */
  readonly writeSettings: (
    settings: ChatRunSettings,
  ) => Promise<ChatRunSettings | null>;
  /** Whether the list calls the chat's sandbox awake. */
  readonly sandboxAwake: () => boolean;
  readonly onState: (state: KeptAutoState) => void;
}

/** Any other close can pass, and Auto is still to be in force after it. */
const LASTING_REFUSALS: ReadonlySet<string> = new Set([
  "CHAT_NOT_VISIBLE",
  "EPIC_NOT_FOUND",
  "CHAT_STORE_UNUSABLE",
  CHAT_SET_ASIDE_CODE,
]);

/**
 * Ends each kept pick once the chat itself has it or was given another value
 * after it, and puts a kept Auto in force: on the chat's settings, on its
 * waiting messages and on the turn that runs, each with the agent it has. A
 * refused write is tried again on a new connection or after a new message. Full
 * access is never written here: it needs the person's press.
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
    readonly over: ChatRunSettings;
    readonly settings: ChatRunSettings;
  } | null = null;
  let read: {
    readonly chat: ChatSessionState["chat"];
    readonly started: string | null;
  } | null = null;
  const askedItems = new Set<string>();
  let turn: {
    readonly turnId: string;
    readonly epoch: number;
    readonly actionId: string;
    readonly accepted: boolean;
  } | null = null;

  const chatSettings = (
    state: ChatSessionState,
    kept: KeptPicks,
  ): ChatRunSettings | null => {
    const own =
      startedMessageSettings(state, kept) ??
      (state.chat === kept.writtenOver ? kept.hostTook : null) ??
      state.chat?.settings ??
      null;
    return written?.over === own ? written.settings : own;
  };

  const noteShownMessage = (
    state: ChatSessionState,
    kept: KeptPicks,
  ): KeptPicks => {
    const { sentMessage } = kept;
    if (sentMessage === null || sentMessage.shownIn !== null) return kept;
    const shownIn = whereShown(state, sentMessage);
    if (shownIn === null) return kept;
    useKeptPicksStore.getState().messageShown(chat, shownIn);
    const noted = { ...kept, sentMessage: { ...sentMessage, shownIn } };
    // The box goes on from the settings the message brought, as after a Send
    // of its own, unless the person has picked in it since.
    const before = chatSettings(state, kept);
    const { currentComposerSettings: current } = state;
    if (
      chatSettings(state, noted) === sentMessage.settings &&
      before !== null &&
      current !== null &&
      chatRunSettingsSeedKey(current) === chatRunSettingsSeedKey(before)
    )
      state.setCurrentComposerSettings(sentMessage.settings);
    return noted;
  };

  // Any other message that starts can make settings the chat's that only the
  // chat's next snapshot tells.
  const settingsUnseen = (
    state: ChatSessionState,
    kept: KeptPicks,
  ): boolean => {
    const started = startedSinceSnapshot(state);
    if (read === null || read.chat !== state.chat)
      read = { chat: state.chat, started };
    return (
      started !== null &&
      started !== read.started &&
      startedMessageSettings(state, kept) === null
    );
  };

  const settingsOnAuto = (
    state: ChatSessionState,
    own: ChatRunSettings | null,
    unseen: boolean,
    knowsAuto: (harnessId: ProviderId) => boolean | null,
  ): boolean => {
    if (own === null || own.permissionMode !== "full_access") return true;
    const knows = knowsAuto(own.harnessId);
    if (knows !== true) return knows === false;
    const attempt = JSON.stringify([
      state.connectionEpoch,
      lastPersonMessage(state)?.messageId ?? null,
      chatRunSettingsSeedKey(own),
    ]);
    // The write is a full set, built from what the chat has: a message on its
    // way makes its own settings the chat's.
    if (writing || attempt === refusedWrite || sendUnanswered(state) || unseen)
      return false;
    writing = true;
    void writeSettings({ ...own, permissionMode: "auto" }).then((settings) => {
      writing = false;
      if (disposed) return;
      if (settings === null) {
        refusedWrite = attempt;
      } else {
        written = { over: own, settings };
        const { currentComposerSettings: current, setCurrentComposerSettings } =
          session.getState();
        // Full access picked in the live box meanwhile is the newer pick.
        if (
          readKeptPicks(chat)?.permissionMode === "auto" &&
          current !== null &&
          sameAgent(current, own) &&
          current.permissionMode === own.permissionMode
        )
          setCurrentComposerSettings({ ...current, permissionMode: "auto" });
      }
      step();
    });
    return false;
  };

  const queueOnAuto = (
    state: ChatSessionState,
    knowsAuto: (harnessId: ProviderId) => boolean | null,
  ): boolean => {
    let onAuto = true;
    for (const item of state.queue.items) {
      if (
        item.kind !== "prompt" ||
        item.sender.type === "agent" ||
        item.status !== "pending" ||
        item.settings.permissionMode !== "full_access"
      )
        continue;
      const knows = knowsAuto(item.settings.harnessId);
      if (knows === false) continue;
      onAuto = false;
      const attempt = JSON.stringify([
        state.connectionEpoch,
        item.queueItemId,
        item.updatedAt,
      ]);
      if (
        knows === null ||
        isOptimisticQueuedItem(item) ||
        askedItems.has(attempt)
      )
        continue;
      askedItems.add(attempt);
      state.queueSettingsUpdate(item.queueItemId, {
        ...item.settings,
        permissionMode: "auto",
      });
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
    if (activeTurn === null) return true;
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

  const putAutoInForce = (
    state: ChatSessionState,
    own: ChatRunSettings | null,
    unseen: boolean,
    messageWaits: boolean,
  ): KeptAutoState => {
    const knowsAuto = input.knowsAuto();
    if (
      knowsAuto === null ||
      state.autoPermissionModeProtocolSupported !== true
    )
      return "waits";
    const everywhere = [
      settingsOnAuto(state, own, unseen, knowsAuto),
      queueOnAuto(state, knowsAuto),
      turnOnAuto(state, knowsAuto),
    ].every(Boolean);
    if (!everywhere || messageWaits || unseen || turnOnItsWay(state))
      return "waits";
    // A kept agent brings Auto along, once the box picks that again.
    return own?.permissionMode === "full_access" &&
      readKeptPicks(chat)?.agent === null
      ? "lacks"
      : "settled";
  };

  const settle = (): KeptAutoState => {
    const state = session.getState();
    const found = readKeptPicks(chat);
    if (found === null) return "settled";
    if (accessEnded(state)) {
      useKeptPicksStore.getState().drop(chat);
      return "settled";
    }
    const overWrite = state.chat === found.writtenOver;
    if (
      state.connectionStatus !== "open" ||
      !hasOwnSnapshot(state) ||
      (overWrite && found.hostTook === null)
    )
      return "waits";
    const kept = noteShownMessage(state, found);
    const messageWaits = messageOnItsWay(
      usePendingSandboxSendStore.getState().sends,
      chat,
      kept,
    );
    const own = chatSettings(state, kept);
    const unseen = settingsUnseen(state, kept);
    // The cloud's copy of a chat that goes to sleep can be from before the
    // write, and a parked message still brings the settings of its press.
    const ends =
      !messageWaits &&
      !messageParked(chat) &&
      (!overWrite || input.sandboxAwake());
    if (ends) endWhatTheChatHas(own, chat, kept);
    if (kept.permissionMode !== "auto") return "settled";
    const auto = putAutoInForce(state, own, unseen, messageWaits);
    if (auto === "settled" && ends && own?.permissionMode !== "full_access")
      useKeptPicksStore.getState().end(chat, "permissionMode");
    return auto;
  };

  const step = (): void => {
    if (stepping || disposed) return;
    // The actions below publish the session's state before they return.
    stepping = true;
    try {
      input.onState(settle());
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

/** A value the chat had neither at a pick nor from the sent message is newer. */
function endWhatTheChatHas(
  own: ChatRunSettings | null,
  chat: KeptPicksChat,
  kept: KeptPicks,
): void {
  if (own === null) return;
  const { end } = useKeptPicksStore.getState();
  const sent = kept.sentMessage?.settings ?? null;
  if (
    kept.agent !== null &&
    (sameAgent(kept.agent, own) ||
      ![...kept.replaced.agent, ...(sent === null ? [] : [sent])].some(
        (agent) => sameAgent(agent, own),
      ))
  )
    end(chat, "agent");
  if (
    kept.permissionMode === "full_access" &&
    (own.permissionMode === "full_access" ||
      !(
        kept.replaced.permissionMode.includes(own.permissionMode) ||
        sent?.permissionMode === own.permissionMode
      ))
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
  return kept.sentMessage?.shownIn === null || holdsMessageForChat(sends, chat);
}

/**
 * In the queue, or as a message whose turn has started. The host gives a
 * message its place before it answers for it, so one that a later record of the
 * chat comes without is over: removed, failed, given back or not loaded.
 */
function whereShown(
  state: ChatSessionState,
  sent: KeptPicksSentMessage,
): KeptPicksSentMessage["shownIn"] {
  const { messageId, answeredOver } = sent;
  if (
    state.queue.items.some(
      (item) =>
        item.kind === "prompt" &&
        item.messageId === messageId &&
        !isOptimisticQueuedItem(item),
    )
  )
    return "queue";
  if (state.messageDelivery?.messageId === messageId && beingPrepared(state))
    return null;
  return state.chat !== answeredOver ||
    state.messages.some((message) => message.messageId === messageId)
    ? "chat"
    : null;
}

function lastPersonMessage(state: ChatSessionState): UserMessage | undefined {
  return state.messages.findLast(
    (message): message is UserMessage =>
      message.role === "user" && message.sender.type !== "agent",
  );
}

/**
 * The person's message that started last, if the chat's record is from before
 * it: the host does not send the settings it made the chat's.
 */
function startedSinceSnapshot(state: ChatSessionState): string | null {
  const last = lastPersonMessage(state);
  return last !== undefined &&
    state.chat !== null &&
    last.timestamp > state.chat.updatedAt
    ? last.messageId
    : null;
}

/** The sent message's, while the chat's record is from before it started. */
function startedMessageSettings(
  state: ChatSessionState,
  { sentMessage }: KeptPicks,
): ChatRunSettings | null {
  return sentMessage?.shownIn === "chat" &&
    startedSinceSnapshot(state) === sentMessage.messageId
    ? sentMessage.settings
    : null;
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

/** The host refuses the chat for good, or lets the person only read it. */
function accessEnded(state: ChatSessionState): boolean {
  return (
    (state.fatalClose !== null &&
      LASTING_REFUSALS.has(state.fatalClose.code)) ||
    (hasOwnSnapshot(state) && state.access?.canAct === false)
  );
}

/** This connection's own snapshot is in, not only an earlier one's. */
function hasOwnSnapshot(state: ChatSessionState): boolean {
  return (
    state.snapshotLoaded &&
    state.transcriptBaselineEpoch === state.connectionEpoch
  );
}

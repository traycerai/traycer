import { useMemo } from "react";
import { create } from "zustand";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { PermissionMode } from "@traycer/protocol/persistence/epic/foundation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";

/** Provider, account, model and the model's options: picked, and kept, as one. */
export type KeptAgent = Pick<
  ChatRunSettings,
  | "harnessId"
  | "profileId"
  | "model"
  | "reasoningEffort"
  | "serviceTier"
  | "ultracode"
>;

/** What a pick changes; `null` for a field it leaves alone. */
export interface KeptPick {
  readonly agent: KeptAgent | null;
  readonly permissionMode: PermissionMode | null;
}

/**
 * What a person picked over the cloud's copy of a chat, until the chat itself
 * has it. The agent's `model` is empty while its provider's models are unknown.
 */
export interface KeptPicks extends KeptPick {
  readonly chat: KeptPicksChat;
  readonly sentMessage: KeptPicksSentMessage | null;
  /** What the chat had at each of the person's picks of a field. */
  readonly replaced: {
    readonly agent: ReadonlyArray<KeptAgent>;
    readonly permissionMode: ReadonlyArray<PermissionMode>;
  };
  /**
   * The chat's record as of the last pick that was also written to its host.
   * It cannot tell whether that write arrived; the next one can.
   */
  readonly writtenOver: ChatSessionState["chat"];
  /** What the host answered that write with, `null` until it has. */
  readonly hostTook: ChatRunSettings | null;
}

/** The held message the chat's host took while picks were kept. */
export interface KeptPicksSentMessage {
  readonly messageId: string;
  /** The settings of its press: the host makes them the chat's as it starts. */
  readonly settings: ChatRunSettings;
  /** The chat's record when the host answered: every later one knows it. */
  readonly answeredOver: ChatSessionState["chat"];
  /**
   * Where the chat has shown it, `chat` also for one that is over. Until then
   * it can still make its own settings the chat's.
   */
  readonly shownIn: "queue" | "chat" | null;
}

export interface KeptPicksChat {
  readonly userId: string | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

interface KeptPicksState {
  readonly byChat: Readonly<Record<string, KeptPicks>>;
  /** One entry per tile whose message waits for a computer to have its chat. */
  readonly parked: ReadonlyArray<KeptPicksChat>;
  /**
   * `chatOwn` is what the chat has at the person's pick, `null` where a kept
   * one is only filled in. `writtenOver` is `null` for a pick that is only
   * kept.
   */
  readonly keep: (
    chat: KeptPicksChat,
    pick: KeptPick,
    chatOwn: ChatRunSettings | null,
    writtenOver: ChatSessionState["chat"],
  ) => void;
  /** The host took `settings` in a write made over `writtenOver`. */
  readonly writeTaken: (
    chat: KeptPicksChat,
    writtenOver: ChatSessionState["chat"],
    settings: ChatRunSettings,
  ) => void;
  readonly end: (chat: KeptPicksChat, field: keyof KeptPick) => void;
  /** For a chat the person can no longer open or act in. */
  readonly drop: (chat: KeptPicksChat) => void;
  /** Does nothing for a chat with no pick kept. */
  readonly messageSent: (
    chat: KeptPicksChat,
    message: Omit<KeptPicksSentMessage, "shownIn">,
  ) => void;
  readonly messageShown: (chat: KeptPicksChat, where: "queue" | "chat") => void;
  /** Answers with what takes the entry away again. */
  readonly park: (chat: KeptPicksChat) => () => void;
}

export const useKeptPicksStore = create<KeptPicksState>()((set) => {
  const change = (
    chat: KeptPicksChat,
    next: (kept: KeptPicks) => KeptPicks,
  ): void =>
    set((state) => {
      const key = keptPicksKey(chat);
      if (!Object.hasOwn(state.byChat, key)) return state;
      const { [key]: kept, ...others } = state.byChat;
      const changed = next(kept);
      return {
        byChat:
          changed.agent === null &&
          changed.permissionMode === null &&
          (changed.sentMessage === null || changed.sentMessage.shownIn !== null)
            ? others
            : { ...others, [key]: changed },
      };
    });
  return {
    byChat: {},
    parked: [],
    keep: (chat, pick, chatOwn, writtenOver) =>
      set((state) => {
        const key = keptPicksKey(chat);
        const kept = Object.hasOwn(state.byChat, key)
          ? state.byChat[key]
          : {
              chat,
              agent: null,
              permissionMode: null,
              sentMessage: null,
              replaced: { agent: [], permissionMode: [] },
              writtenOver: null,
              hostTook: null,
            };
        return {
          byChat: {
            ...state.byChat,
            [key]: {
              ...kept,
              agent: pick.agent ?? kept.agent,
              permissionMode: pick.permissionMode ?? kept.permissionMode,
              writtenOver: writtenOver ?? kept.writtenOver,
              hostTook: writtenOver === null ? kept.hostTook : null,
              replaced: {
                agent:
                  chatOwn !== null && pick.agent !== null
                    ? [...kept.replaced.agent, agentOf(chatOwn)]
                    : kept.replaced.agent,
                permissionMode:
                  chatOwn !== null && pick.permissionMode !== null
                    ? [...kept.replaced.permissionMode, chatOwn.permissionMode]
                    : kept.replaced.permissionMode,
              },
            },
          },
        };
      }),
    writeTaken: (chat, writtenOver, settings) =>
      change(chat, (kept) =>
        kept.writtenOver === writtenOver
          ? { ...kept, hostTook: settings }
          : kept,
      ),
    end: (chat, field) => change(chat, (kept) => ({ ...kept, [field]: null })),
    drop: (chat) =>
      change(chat, (kept) => ({
        ...kept,
        agent: null,
        permissionMode: null,
        sentMessage: null,
      })),
    messageSent: (chat, message) =>
      change(chat, (kept) => ({
        ...kept,
        sentMessage: { ...message, shownIn: null },
      })),
    messageShown: (chat, where) =>
      change(chat, (kept) => ({
        ...kept,
        sentMessage:
          kept.sentMessage === null
            ? null
            : { ...kept.sentMessage, shownIn: where },
      })),
    park: (chat) => {
      set((state) => ({ parked: [...state.parked, chat] }));
      return () =>
        set((state) => ({
          parked: state.parked.filter((entry) => entry !== chat),
        }));
    },
  };
});

clearOnAccountChange(() => useKeptPicksStore.setState({ byChat: {} }));

function keptPicksKey(chat: KeptPicksChat): string {
  return JSON.stringify([chat.userId, chat.epicId, chat.chatId, chat.hostId]);
}

export function readKeptPicks(chat: KeptPicksChat): KeptPicks | null {
  const { byChat } = useKeptPicksStore.getState();
  const key = keptPicksKey(chat);
  return Object.hasOwn(byChat, key) ? byChat[key] : null;
}

/** A message pressed in the chat's tile has not gone to its host yet. */
export function messageParked(chat: KeptPicksChat): boolean {
  const key = keptPicksKey(chat);
  return useKeptPicksStore
    .getState()
    .parked.some((entry) => keptPicksKey(entry) === key);
}

/** For a chat that now lives on `chat.hostId`: drops what was picked elsewhere. */
export function dropKeptPicksOnOtherHosts(
  chat: Omit<KeptPicksChat, "userId">,
): void {
  const { byChat, drop } = useKeptPicksStore.getState();
  for (const { chat: kept } of Object.values(byChat)) {
    if (
      kept.epicId === chat.epicId &&
      kept.chatId === chat.chatId &&
      kept.hostId !== chat.hostId
    )
      drop(kept);
  }
}

/** The signed-in person's picks for a chat, or `null`, and the chat as theirs. */
export function useKeptPicks(input: Omit<KeptPicksChat, "userId">): {
  readonly chat: KeptPicksChat;
  readonly kept: KeptPicks | null;
} {
  const { epicId, chatId, hostId } = input;
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const chat = useMemo(
    () => ({ userId, epicId, chatId, hostId }),
    [userId, epicId, chatId, hostId],
  );
  return { chat, kept: useKeptPicksStore(() => readKeptPicks(chat)) };
}

export function agentOf(settings: ChatRunSettings): KeptAgent {
  return {
    harnessId: settings.harnessId,
    profileId: settings.profileId,
    model: settings.model,
    reasoningEffort: settings.reasoningEffort,
    serviceTier: settings.serviceTier,
    ultracode: settings.ultracode,
  };
}

export function sameAgent(a: KeptAgent, b: KeptAgent): boolean {
  return (
    a.harnessId === b.harnessId &&
    a.profileId === b.profileId &&
    a.model === b.model &&
    a.reasoningEffort === b.reasoningEffort &&
    a.serviceTier === b.serviceTier &&
    a.ultracode === b.ultracode
  );
}

/** `settings` with the picks on top; the same object when they change nothing. */
export function withPick(
  settings: ChatRunSettings,
  pick: KeptPick | null,
): ChatRunSettings {
  if (pick === null) return settings;
  const agent = pick.agent ?? settings;
  const permissionMode = pick.permissionMode ?? settings.permissionMode;
  if (
    sameAgent(agent, settings) &&
    permissionMode === settings.permissionMode
  ) {
    return settings;
  }
  const sameAccount =
    agent.harnessId === settings.harnessId &&
    agent.profileId === settings.profileId;
  return {
    ...settings,
    ...agentOf({ ...settings, ...agent }),
    permissionMode,
    // The binding names the account it was made for.
    profileBinding: sameAccount ? settings.profileBinding : undefined,
  };
}

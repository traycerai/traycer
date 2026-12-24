import { useMemo } from "react";
import { create } from "zustand";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { PermissionMode } from "@traycer/protocol/persistence/epic/foundation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";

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
  /**
   * The held message the chat's host took while these were kept, and whether
   * the chat shows it yet: until then it can still make its own settings the
   * chat's.
   */
  readonly sentMessage: {
    readonly messageId: string;
    readonly shown: boolean;
  } | null;
  /** What the chat had when the person first picked each field. */
  readonly replaced: KeptPick;
}

export interface KeptPicksChat {
  readonly userId: string | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

interface KeptPicksState {
  readonly byChat: Readonly<Record<string, KeptPicks>>;
  readonly keep: (
    chat: KeptPicksChat,
    pick: KeptPick,
    chatOwn: KeptPick,
  ) => void;
  readonly end: (chat: KeptPicksChat, field: keyof KeptPick) => void;
  /** Does nothing for a chat with no pick kept. */
  readonly messageSent: (chat: KeptPicksChat, messageId: string) => void;
  readonly messageShown: (chat: KeptPicksChat) => void;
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
          (changed.sentMessage === null || changed.sentMessage.shown)
            ? others
            : { ...others, [key]: changed },
      };
    });
  return {
    byChat: {},
    keep: (chat, pick, chatOwn) =>
      set((state) => {
        const key = keptPicksKey(chat);
        const kept = Object.hasOwn(state.byChat, key)
          ? state.byChat[key]
          : {
              chat,
              agent: null,
              permissionMode: null,
              sentMessage: null,
              replaced: { agent: null, permissionMode: null },
            };
        return {
          byChat: {
            ...state.byChat,
            [key]: {
              ...kept,
              agent: pick.agent ?? kept.agent,
              permissionMode: pick.permissionMode ?? kept.permissionMode,
              replaced: {
                agent:
                  pick.agent !== null && kept.agent === null
                    ? chatOwn.agent
                    : kept.replaced.agent,
                permissionMode:
                  pick.permissionMode !== null && kept.permissionMode === null
                    ? chatOwn.permissionMode
                    : kept.replaced.permissionMode,
              },
            },
          },
        };
      }),
    end: (chat, field) => change(chat, (kept) => ({ ...kept, [field]: null })),
    messageSent: (chat, messageId) =>
      change(chat, (kept) => ({
        ...kept,
        sentMessage: { messageId, shown: false },
      })),
    messageShown: (chat) =>
      change(chat, (kept) => ({
        ...kept,
        sentMessage:
          kept.sentMessage === null
            ? null
            : { ...kept.sentMessage, shown: true },
      })),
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

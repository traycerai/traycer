import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  useEpicUpdateChatProfile,
  useEpicUpdateChatRunSettings,
} from "@/hooks/epic/use-epic-chat-mutations";
import { enqueuePersistChatRunSettings } from "@/lib/chats/chat-run-settings-write-queue";
import { moveOwnWaitingMessages } from "@/lib/chats/waiting-messages-account";
import { toastFromHostError } from "@/lib/host-error-toast";
import { namedTraycerAccount } from "@/lib/traycer-accounts/traycer-accounts";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  useKeptPicksStore,
  type KeptPicksChat,
} from "@/stores/composer/kept-picks-store";

const ACCOUNT_CHANGING = "The account is changing. Try again in a moment.";
const ACCOUNT_NOT_CHANGED = "Couldn't change the account.";

export interface ChatSettingsWrites {
  /**
   * Mirrors the box's settings onto the chat's record, so a turn nobody sends
   * from here runs on them. An old host refuses the method, and the next send
   * carries them instead.
   */
  readonly persist: (settings: ChatRunSettings) => void;
  /**
   * {@link persist} for another Traycer account to pay. Resolves with whether
   * that account pays now. One the host refuses leaves the box on the account
   * that still pays (`before`, for a chat that names none), and says so.
   */
  readonly changeAccount: (
    settings: ChatRunSettings,
    before: string | null,
  ) => Promise<boolean>;
  /** Why nothing is sent while the account the box shows does not pay yet. */
  readonly accountChangeRefusal: () => string | null;
}

/** Every write of an open chat's settings, in the order they were made. */
export function useChatSettingsWrites(input: {
  readonly handle: ChatSessionStoreHandle;
  readonly epicId: string;
  readonly chatId: string;
  readonly keptPicksChat: KeptPicksChat;
}): ChatSettingsWrites {
  const { epicId, chatId, keptPicksChat } = input;
  const { store } = input.handle;
  const { mutateAsync: writeSettings } = useEpicUpdateChatRunSettings();
  const { mutateAsync: writeAccount } = useEpicUpdateChatProfile();
  const changes = useRef(0);

  const write = useCallback(
    async (settings: ChatRunSettings): Promise<unknown> => {
      const { chat: writtenOver } = store.getState();
      const outcome: { failure: unknown } = { failure: null };
      const taken = await enqueuePersistChatRunSettings(
        async (request) => {
          try {
            const held = store.getState().chat?.settings ?? null;
            // The host refuses settings that take the chat off the account
            // that pays for it: that is a change of its own.
            if (held !== null && leavesAccount(held, request.settings)) {
              const { profileId } = request.settings;
              await writeAccount({ epicId, chatId, profileId });
              noteTaken(store, { ...held, profileId });
            }
            const response = await writeSettings(request);
            if (response.updated) noteTaken(store, request.settings);
            return response;
          } catch (error) {
            outcome.failure = error;
            throw error;
          }
        },
        { epicId, chatId, settings },
      );
      if (taken !== null)
        useKeptPicksStore
          .getState()
          .writeTaken(keptPicksChat, writtenOver, taken);
      return outcome.failure;
    },
    [chatId, epicId, keptPicksChat, store, writeAccount, writeSettings],
  );

  const persist = useCallback(
    (settings: ChatRunSettings): void => {
      void write(settings);
    },
    [write],
  );

  const changeAccount = useCallback(
    async (
      settings: ChatRunSettings,
      before: string | null,
    ): Promise<boolean> => {
      changes.current += 1;
      const failure = await write(settings);
      changes.current -= 1;
      const {
        chat,
        currentComposerSettings: shown,
        setCurrentComposerSettings,
      } = store.getState();
      const held = chat?.settings ?? null;
      const pays = namedTraycerAccount(held) === null ? null : held?.profileId;
      if (pays === settings.profileId) return true;
      // A later pick that took this one's place answers for itself.
      if (failure === null) return false;
      if (
        shown?.harnessId !== settings.harnessId ||
        shown.profileId !== settings.profileId
      )
        return false;
      setCurrentComposerSettings({ ...shown, profileId: pays ?? before });
      if (failure instanceof HostRpcError)
        toastFromHostError(failure, ACCOUNT_NOT_CHANGED);
      else toast.error(ACCOUNT_NOT_CHANGED);
      return false;
    },
    [store, write],
  );

  const accountChangeRefusal = useCallback(
    () => (changes.current > 0 ? ACCOUNT_CHANGING : null),
    [],
  );
  return { persist, changeAccount, accountChangeRefusal };
}

/**
 * Puts an open chat on the account `target` names, for an action the computer
 * takes only on the account the chat is on. The box and the person's waiting
 * messages follow. `null` where that account pays already, else resolves with
 * why it was refused, or `null` once it pays.
 */
export function useMoveChatToAccount(input: {
  readonly handle: ChatSessionStoreHandle | null;
  readonly epicId: string;
  readonly chatId: string;
}): {
  readonly moving: boolean;
  readonly moveTo: (
    target: ChatRunSettings,
  ) => Promise<HostRpcError | null> | null;
} {
  const { handle, epicId, chatId } = input;
  const { mutateAsync: writeAccount, isPending: moving } =
    useEpicUpdateChatProfile();
  const moveTo = useCallback(
    (target: ChatRunSettings): Promise<HostRpcError | null> | null => {
      const held = handle?.store.getState().chat?.settings ?? null;
      if (handle === null || held === null || !leavesAccount(held, target))
        return null;
      const { profileId } = target;
      return writeAccount({ epicId, chatId, profileId }).then(
        () => {
          followAccount(handle.store, { ...held, profileId });
          return null;
        },
        (error: HostRpcError) => error,
      );
    },
    [chatId, epicId, handle, writeAccount],
  );
  return { moving, moveTo };
}

function followAccount(
  store: ChatSessionStoreHandle["store"],
  paid: ChatRunSettings,
): void {
  const { profileId } = paid;
  noteTaken(store, paid);
  const { currentComposerSettings: shown, setCurrentComposerSettings } =
    store.getState();
  if (shown?.harnessId === "traycer")
    setCurrentComposerSettings({ ...shown, profileId });
  moveOwnWaitingMessages(store, {
    viewerUserId: useAuthStore.getState().profile?.userId ?? null,
    profileId,
    exceptQueueItemId: null,
  });
}

function leavesAccount(held: ChatRunSettings, next: ChatRunSettings): boolean {
  return (
    namedTraycerAccount(held) !== null &&
    namedTraycerAccount(next) !== null &&
    held.profileId !== next.profileId
  );
}

/**
 * The host sends no snapshot for a settings write. Who pays is noted from its
 * answer, for the next change of account to start from.
 */
function noteTaken(
  store: ChatSessionStoreHandle["store"],
  settings: ChatRunSettings,
): void {
  store.setState((state) =>
    state.chat === null ||
    (namedTraycerAccount(state.chat.settings) === null &&
      namedTraycerAccount(settings) === null)
      ? state
      : { chat: { ...state.chat, settings } },
  );
}

import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  useEpicUpdateChatProfile,
  useEpicUpdateChatRunSettings,
} from "@/hooks/epic/use-epic-chat-mutations";
import { enqueuePersistChatRunSettings } from "@/lib/chats/chat-run-settings-write-queue";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  chatPaysFor,
  leavesAccount,
  namedTraycerAccount,
} from "@/lib/traycer-accounts/traycer-accounts";
import { ACCOUNT_NOT_CHANGED } from "@/lib/traycer-accounts/traycer-account-hint";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  useKeptPicksStore,
  type KeptPicksChat,
} from "@/stores/composer/kept-picks-store";

const ACCOUNT_CHANGING = "The account is changing. Try again in a moment.";

/** What the host took in a write's place, or `null` and why it took nothing. */
interface SettingsWrite {
  readonly taken: ChatRunSettings | null;
  /** `null` also where the host answered that nothing changed. */
  readonly failure: unknown;
}

export interface ChatSettingsWrites {
  /**
   * Mirrors the box's settings onto the chat's record, so a turn nobody sends
   * from here runs on them. An old host refuses the method, and the next send
   * carries them instead. Resolves once the host answered, whatever it said.
   */
  readonly persist: (settings: ChatRunSettings) => Promise<void>;
  /**
   * {@link persist} for another Traycer account to pay. Resolves with whether
   * that account pays now. One the host does not take leaves the box on the
   * account that still pays (`before`, for a chat that names none), and says so.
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
  // The pick the host has not taken. A later write made while the box still
  // showed it must not make it after all.
  const untaken = useRef<string | null>(null);
  // Why the write that ran last took nothing, also for the ones it replaced.
  const failure = useRef<unknown>(null);

  const write = useCallback(
    async (settings: ChatRunSettings): Promise<SettingsWrite> => {
      const { chat: writtenOver } = store.getState();
      const taken = await enqueuePersistChatRunSettings(
        async (request) => {
          const { profileId = null } = request.settings;
          const held = store.getState().chat?.settings ?? null;
          const leaves = held !== null && leavesAccount(held, request.settings);
          // It took nothing for the reason the pick itself did.
          if (leaves && untaken.current === profileId)
            return { updated: false };
          failure.current = null;
          try {
            // The host refuses settings that take the chat off the account
            // that pays for it: that is a change of its own.
            if (leaves) {
              untaken.current = profileId;
              const account = await writeAccount({ epicId, chatId, profileId });
              if (!account.updated) return account;
              untaken.current = null;
              noteTaken(store, { ...held, profileId });
            }
            const response = await writeSettings(request);
            if (response.updated) noteTaken(store, request.settings);
            return response;
          } catch (error) {
            failure.current = error;
            throw error;
          }
        },
        { epicId, chatId, settings },
      );
      if (taken !== null)
        useKeptPicksStore
          .getState()
          .writeTaken(keptPicksChat, writtenOver, taken);
      // Whoever pays now, the box is to show it.
      else if (namedTraycerAccount(settings) !== null)
        store.getState().checkSendDelivery();
      return { taken, failure: failure.current };
    },
    [chatId, epicId, keptPicksChat, store, writeAccount, writeSettings],
  );

  const persist = useCallback(
    async (settings: ChatRunSettings): Promise<void> => {
      await write(settings);
    },
    [write],
  );

  const changeAccount = useCallback(
    async (
      settings: ChatRunSettings,
      before: string | null,
    ): Promise<boolean> => {
      // A change made while a pick waits for its answer is not a new pick.
      if (changes.current === 0) untaken.current = null;
      changes.current += 1;
      const { taken, failure } = await write(settings);
      changes.current -= 1;
      // A later pick that took this one's place answers for itself.
      if (taken !== null) return chatPaysFor(taken, settings);
      const {
        chat,
        currentComposerSettings: shown,
        setCurrentComposerSettings,
      } = store.getState();
      if (shown === null || !chatPaysFor(shown, settings)) return false;
      const held = chat?.settings ?? null;
      const pays = namedTraycerAccount(held) === null ? null : held?.profileId;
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

/** What came of putting a chat on another account. */
export type AccountMove =
  | { readonly kind: "pays" }
  /** `error` is `null` where the host answered that nothing changed. */
  | { readonly kind: "refused"; readonly error: HostRpcError | null };

/**
 * Puts an open chat on the account `target` names, for an action the computer
 * takes only on the account the chat is on. The box and the chat's waiting
 * messages follow. `null` where that account pays already.
 */
export function useMoveChatToAccount(input: {
  readonly handle: ChatSessionStoreHandle | null;
  readonly epicId: string;
  readonly chatId: string;
}): {
  readonly moving: boolean;
  readonly moveTo: (target: ChatRunSettings) => Promise<AccountMove> | null;
} {
  const { handle, epicId, chatId } = input;
  const { mutateAsync: writeAccount, isPending: moving } =
    useEpicUpdateChatProfile();
  const moveTo = useCallback(
    (target: ChatRunSettings): Promise<AccountMove> | null => {
      const held = handle?.store.getState().chat?.settings ?? null;
      if (handle === null || held === null || !leavesAccount(held, target))
        return null;
      const { profileId } = target;
      const refused = (error: HostRpcError | null): AccountMove => {
        handle.store.getState().checkSendDelivery();
        return { kind: "refused", error };
      };
      return writeAccount({ epicId, chatId, profileId }).then(({ updated }) => {
        if (!updated) return refused(null);
        followAccount(handle.store, { ...held, profileId });
        return { kind: "pays" };
      }, refused);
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
  const {
    currentComposerSettings: shown,
    setCurrentComposerSettings,
    restampQueuedItemSettings,
  } = store.getState();
  if (shown !== null && shown.harnessId !== "traycer") return;
  const settings = shown === null ? paid : { ...shown, profileId };
  if (shown !== null) setCurrentComposerSettings(settings);
  restampQueuedItemSettings(settings, null);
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

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useWritePress, writePressEnded } from "@/hooks/use-write-press";
import {
  submitAccountChangedOnHost,
  type ComposerSubmitAccount,
} from "@/lib/composer/composer-submit-generation";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { desktopLandingSends } from "@/lib/persist/landing-sends-port";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import type { ChatComposerSubmitInput } from "./chat-composer";

type Submit = (input: ChatComposerSubmitInput) => boolean | Promise<boolean>;
const REFUSED = "Not sent. Try again.";
export const OTHER_TAB_WAITING =
  "Your messages in another tab are still waiting to send.";

function resetRefusal(outcome: { refused: boolean }): void {
  outcome.refused = false;
}

export type ShowTabBlocked = NonNullable<
  ChatComposerSubmitInput["onTabBlocked"]
>;

export interface HandoverStatus {
  readonly onTabBlocked: ShowTabBlocked;
  readonly busy: boolean;
  readonly notice: string | null;
  readonly clear: () => void;
}

interface RetryReadiness {
  readonly hostId: string | null;
  readonly blocked: boolean;
  readonly toolbarStore: ComposerToolbarStore;
}

// Desktop refused before taking the draft. The retry is still a first send,
// so a new account check or default can invalidate it.
function canRetry(
  live: RetryReadiness,
  hostId: string | null,
  automatic: ComposerSubmitAccount | null,
): boolean {
  if (live.blocked || live.hostId !== hostId) return false;
  return (
    automatic === null ||
    !submitAccountChangedOnHost(automatic, {
      ...live.toolbarStore.getState().selection,
      hostId: live.hostId,
    })
  );
}

export function useDraftHandover(
  address: ChatDraftAddress,
  submit: Submit | null,
  enabled: boolean,
  { hostId, blocked, toolbarStore }: RetryReadiness,
) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const current = useRef({ submit, hostId, blocked, toolbarStore });
  const takePress = useWritePress();
  const cancel = useRef<(() => void) | null>(null);
  const unsubscribe = useRef<(() => void) | null>(null);
  const clear = useCallback(() => {
    cancel.current?.();
    unsubscribe.current?.();
    unsubscribe.current = null;
    setNotice(null);
  }, []);
  const onTabBlocked = useCallback<ShowTabBlocked>(
    (subscribe) => {
      unsubscribe.current?.();
      setNotice(OTHER_TAB_WAITING);
      unsubscribe.current = subscribe(clear);
    },
    [clear],
  );
  const refuse = useCallback(() => {
    unsubscribe.current?.();
    const before = readComposerDraftSnapshot(address);
    unsubscribe.current = useComposerDraftStore.subscribe(() => {
      const now = readComposerDraftSnapshot(address);
      if (now.revision !== before.revision || now.draftId !== before.draftId)
        clear();
    });
    setNotice(REFUSED);
  }, [address, clear]);
  useLayoutEffect(() => {
    current.current = { submit, hostId, blocked, toolbarStore };
  }, [submit, hostId, blocked, toolbarStore]);
  useLayoutEffect(
    () => clear,
    [address.chatId, address.epicId, hostId, clear, enabled],
  );

  const attempt = useCallback(
    (
      message: ChatComposerSubmitInput,
    ): boolean | "refusal-reported" | Promise<boolean> => {
      if (!enabled) return submit?.(message) ?? false;
      if (cancel.current !== null) return false;
      clear();
      const press = takePress();
      const toolbar = toolbarStore.getState();
      const automatic =
        toolbar.catalog.defaultsSignedOutAccount === true &&
        !toolbar.accountChosen
          ? { ...message.settings, hostId }
          : null;
      const before = readComposerDraftSnapshot(address);
      // A suspended renderer can pause the monotonic clock on some systems.
      const deadline = performance.now() + 2000;
      const wallDeadline = Date.now() + 2000;
      const outcome = { refused: false, blocked: false };
      const input = {
        ...message,
        onTabBlocked: (subscribe: (listener: () => void) => () => void) => {
          outcome.blocked = true;
          onTabBlocked(subscribe);
        },
        ...(desktopLandingSends()
          ? {
              desktopAttempt: {
                messageId: crypto.randomUUID(),
                clientActionId: crypto.randomUUID(),
                onRefused: () => {
                  outcome.refused = true;
                },
              },
            }
          : {}),
      };
      const result = submit?.(input) ?? false;
      if (result !== false) return result;
      if (outcome.blocked) return "refusal-reported";
      if (!outcome.refused) {
        refuse();
        return "refusal-reported";
      }

      // Only the synchronous, pre-wire desktop take can request another
      // attempt. Once accepted, even an unacknowledged frame belongs to the
      // reconciler alone. The whole interval has a single message identity.
      setBusy(true);
      return new Promise<boolean>((resolve) => {
        let timer: number;
        function finish(sent: boolean): void {
          if (cancel.current !== stop) return;
          window.clearTimeout(timer);
          cancel.current = null;
          setBusy(false);
          resolve(sent);
        }
        function stop(): void {
          finish(false);
        }
        function retry(): void {
          const draft = readComposerDraftSnapshot(address);
          if (
            writePressEnded(press) ||
            before.draftId !== draft.draftId ||
            before.revision !== draft.revision
          ) {
            stop();
            return;
          }
          const live = current.current;
          if (
            performance.now() >= deadline ||
            Date.now() >= wallDeadline ||
            !canRetry(live, hostId, automatic)
          ) {
            refuse();
            stop();
            return;
          }
          resetRefusal(outcome);
          const sent = live.submit?.(input) ?? false;
          if (typeof sent !== "boolean") {
            void sent.then(finish, stop);
            return;
          }
          const remaining = deadline - performance.now();
          if (!sent && outcome.refused && remaining > 0) {
            timer = window.setTimeout(retry, Math.min(250, remaining));
            return;
          }
          if (!sent && !outcome.blocked) refuse();
          finish(sent);
        }
        cancel.current = stop;
        timer = window.setTimeout(retry, 250);
      });
    },
    [
      address,
      clear,
      enabled,
      hostId,
      onTabBlocked,
      refuse,
      submit,
      takePress,
      toolbarStore,
    ],
  );
  return { busy, notice, clear, refuse, attempt, onTabBlocked };
}

import { useEffect, useEffectEvent } from "react";
import { create, useStore } from "zustand";
import type { PermissionMode } from "@/components/home/data/landing-options";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

/** What a message sent from outside a composer starts its bot with. */
interface AskedSend {
  readonly permission: PermissionMode;
  readonly askedAt: number;
}

/**
 * A composer that is not ready by then keeps the message for the person to
 * send: a message must not go out on its own long after the press.
 */
const READY_WITHIN_MS = 30_000;

/** The drafts whose message was sent before their composer was open. */
const useAskedSends = create<ReadonlyMap<string, AskedSend>>(() => new Map());

/** Sends the draft's message as soon as its composer can. */
export function sendDraftOnceReady(
  draftId: string,
  permission: PermissionMode,
): void {
  useAskedSends.setState(
    (asked) => new Map(asked).set(draftId, { permission, askedAt: Date.now() }),
    true,
  );
}

function forgetAskedSend(draftId: string): void {
  useAskedSends.setState((asked) => {
    const rest = new Map(asked);
    rest.delete(draftId);
    return rest;
  }, true);
}

/** The composer's side of {@link sendDraftOnceReady}. */
export function useSendOnceReady(input: {
  readonly draftId: string | null;
  readonly toolbarStore: ComposerToolbarStore;
  /** Whether a press on Send would send now. */
  readonly ready: boolean;
  readonly send: () => void;
}): void {
  const { draftId, ready, toolbarStore } = input;
  const asked = useAskedSends((state) =>
    draftId === null ? undefined : state.get(draftId),
  );
  const permission = useStore(toolbarStore, (state) => state.permission);
  const send = useEffectEvent(input.send);
  useEffect(() => {
    if (draftId === null || asked === undefined || !ready) return;
    if (Date.now() - asked.askedAt > READY_WITHIN_MS) {
      forgetAskedSend(draftId);
      return;
    }
    // Sent with the next draw, once the toolbar has it.
    if (permission !== asked.permission) {
      toolbarStore.getState().setPermission(asked.permission);
      if (toolbarStore.getState().permission === asked.permission) return;
    }
    forgetAskedSend(draftId);
    send();
  }, [asked, draftId, permission, ready, toolbarStore]);
}

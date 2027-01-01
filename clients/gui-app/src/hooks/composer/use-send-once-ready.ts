import { useEffect, useEffectEvent } from "react";
import { create, useStore } from "zustand";
import type { PermissionMode } from "@/components/home/data/landing-options";
import type { ComposerDictation } from "@/hooks/composer/use-composer-dictation";
import { pressedHost, type PressedHost } from "@/lib/host/host-owner";
import { stoppedForNewOwner } from "@/lib/host/host-owner-notice";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

/** What a message sent from outside a composer starts its bot with. */
interface AskedSend {
  readonly permission: PermissionMode;
  readonly askedAt: number;
  readonly host: PressedHost;
}

/**
 * A composer that is not ready by then keeps the message for the person to
 * send: a message must not go out on its own long after the press.
 */
const READY_WITHIN_MS = 30_000;

/** The drafts whose message was sent before their composer was open. */
const useAskedSends = create<ReadonlyMap<string, AskedSend>>(() => new Map());

/** Whether a speech session is starting, recording or still sending words here. */
export function hasPendingDictation({
  dictationControl,
  dictationSessionOpen,
}: Pick<
  ComposerDictation,
  "dictationControl" | "dictationSessionOpen"
>): boolean {
  const state = dictationControl?.state ?? "idle";
  return (
    dictationSessionOpen ||
    state === "requesting" ||
    state === "recording" ||
    state === "transcribing"
  );
}

/** Sends the draft's message as soon as its composer can. */
export function sendDraftOnceReady(
  draftId: string,
  permission: PermissionMode,
  hostId: string,
): void {
  const host = pressedHost(hostId);
  useAskedSends.setState(
    (asked) =>
      new Map(asked).set(draftId, { permission, askedAt: Date.now(), host }),
    true,
  );
}

/**
 * Leaves the draft's message to the person, who sends it with a press of their
 * own. A composer says so as they change it: what they are still writing must
 * not go out.
 */
export function forgetAskedSend(draftId: string): void {
  useAskedSends.setState((asked) => {
    if (!asked.has(draftId)) return asked;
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
  /** Whether the person is dictating into this box. */
  readonly dictating: boolean;
  readonly send: () => void;
}): void {
  const { dictating, draftId, ready, toolbarStore } = input;
  const asked = useAskedSends((state) =>
    draftId === null ? undefined : state.get(draftId),
  );
  const permission = useStore(toolbarStore, (state) => state.permission);
  const send = useEffectEvent(input.send);
  useEffect(() => {
    if (draftId === null || asked === undefined) return;
    if (dictating) {
      forgetAskedSend(draftId);
      return;
    }
    if (!ready) return;
    if (Date.now() - asked.askedAt > READY_WITHIN_MS) {
      forgetAskedSend(draftId);
      return;
    }
    if (stoppedForNewOwner(asked.host.owner, asked.host.hostId)) {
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
  }, [asked, dictating, draftId, permission, ready, toolbarStore]);
}

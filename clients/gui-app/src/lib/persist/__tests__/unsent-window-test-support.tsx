import type { JsonContent } from "@traycer/protocol/common/registry";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { shownPayer } from "@/lib/traycer-accounts/shown-payer";
import { PENDING_TRAYCER_ACCOUNTS } from "@/lib/traycer-accounts/traycer-accounts";
import { renderHook } from "@testing-library/react";
import { expect, onTestFinished } from "vitest";
import { useStore } from "zustand";
import { plainRestoreTarget } from "@/hooks/chats/test-support/plain-restore-target";
import { NO_FILES } from "@/lib/composer/message-files";

import { installFakeWebLocks } from "../test-support/fake-web-locks";
import {
  address,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  identity,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { UndeliveredSendsTestMain } from "./undelivered-sends-test-main";

export const harness = createMirroredDraftDeliveryHarness();

export function snapshot(renderer: Pick<Renderer, "session" | "chat">) {
  renderer.chat.emitLegacySnapshot(renderer.session.callbacks(), identity, {
    pendingFallback: undefined,
    pendingReturn: undefined,
  });
}

export function lose(renderer: Pick<Renderer, "session" | "chat">) {
  renderer.session
    .callbacks()
    .onConnectionStatus("reconnecting", null, null, null);
  snapshot(renderer);
}

export async function controls(
  renderer: Pick<Renderer, "session" | "composer">,
  id: string,
) {
  const { useUnsentMessages, useUnsentSends } =
    await import("@/hooks/chats/use-unsent-messages");
  const { readUnsentMessage } =
    await import("@/stores/chats/unsent-message-store");
  const { unconfirmedSendActionIdsOf, recoverableSend } =
    await import("@/stores/chats/chat-session-store");
  const { handle } = renderer.session;
  let consent: Promise<boolean> | null = null;
  const { result } = renderHook(() => {
    const state = useStore(handle.store);
    const messages = useUnsentMessages({
      state,
      ...address,
      userId: handle.userId,
    });
    const offers = [...messages];
    for (const actionId of unconfirmedSendActionIdsOf(state)) {
      const offer = recoverableSend(state.pendingActions[actionId], null);
      if (offer)
        offers.push({
          ...offer,
          ...address,
          userId: handle.userId,
          hostId: identity.hostId,
        });
    }
    return useUnsentSends({
      messages: offers,
      handle,
      ...address,
      hostId: identity.hostId,
      canAct: true,
      draftTarget: plainRestoreTarget(address.epicId, address.chatId),
      isQueueEditOpen: () => false,
      accountChangeRefusal: () => null,
      payer: shownPayer(PENDING_TRAYCER_ACCOUNTS),
      supplyFiles: () => Promise.resolve({ kind: "supplied", files: NO_FILES }),
      send: (_message, _content, dispatch) =>
        consent ? consent.then((allowed) => allowed && dispatch()) : dispatch(),
    })?.get(id);
  });
  return {
    askBeforeSending: (answer: Promise<boolean>) => {
      consent = answer;
    },
    retrying: () => result.current?.retrying,
    visible: () => result.current !== undefined,
    canRetry: () => typeof result.current?.retry === "function",
    read: () => readUnsentMessage(id),
    draft: () => renderer.composer.readComposerDraftSnapshot(address).content,
    press: (button: "retry" | "edit" | "remove") => {
      const action = result.current?.[button];
      if (!action) throw new Error("Expected " + button);
      action();
    },
  };
}

export async function twoWindows(storage: "desktop" | "browser") {
  const locks = installFakeWebLocks();
  onTestFinished(() => {
    locks.releaseAll();
    locks.restore();
  });
  const { main, ledger } = await harness.startMain();
  const saved = await UndeliveredSendsTestMain.startDefault();
  onTestFinished(() => saved.remove());
  const bridge = storage === "desktop" ? saved : null;
  const a = await harness.openRendererBeforeSnapshot(
    main,
    ledger,
    "w1",
    bridge,
  );
  snapshot(a);
  const id = dispatchCaptured(a);
  lose(a);
  const first = await controls(a, id);
  const b = await harness.openRendererBeforeSnapshot(
    main,
    ledger,
    "w2",
    bridge,
  );
  snapshot(b);
  const second = await controls(b, id);
  expect(first.read()?.messageId).toBe(id);
  expect(second.read()?.messageId).toBe(id);
  return { a, b, first, second, locks, saved, main, ledger, id };
}

export async function waitingEdit(
  renderer: Pick<Renderer, "session">,
  content: JsonContent,
) {
  const { parkedSend } = await import("@/hooks/chats/use-evicted-chat-send");
  const { editReconnectDraft } =
    await import("@/hooks/chats/reconnect-draft-return");
  const parked = parkedSend(
    {
      content,
      contentText: "message",
      restartConfirmed: false,
      files: NO_FILES,
      settings: PICKED_SETTINGS,
      deliveryPolicy: "auto",
      attachments: [],
      restore: { content, browserAnnotations: [] },
    },
    { type: "user", userId: identity.userId },
    identity.hostId,
    () => true,
  );
  return {
    id: parked.row.messageId,
    edit: () =>
      editReconnectDraft(
        { ...address, hostId: identity.hostId },
        { ...parked, session: renderer.session.handle.store },
        () => true,
      ),
  };
}

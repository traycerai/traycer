import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  editedContent,
  harness,
  openRenderer,
  windowedProofSnapshot,
} from "./mirrored-draft-delivery.fixture";
import {
  address,
  base,
  dispatchCaptured,
  holdComposerProjections,
  identity,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

await import("@/stores/chats/__tests__/chat-session-test-support");

function userMessage(messageId: string) {
  return {
    role: "user" as const,
    messageId,
    sender: { type: "user" as const, userId: identity.userId },
    message: {
      kind: "user" as const,
      content: MESSAGE_CONTENT,
      browserAnnotations: [],
    },
    timestamp: 101,
    sessionAnchor: null,
  };
}

async function sendDraft() {
  const { main, ledger } = await harness.startMain();
  const projection = holdComposerProjections(main, "sender");
  harness.cleanup.push(() => projection.release());
  const renderer = await openRenderer(main, ledger, "sender");
  const { composer, session } = renderer;
  const draft = () => composer.readComposerDraftSnapshot(address);
  const write = (content: JsonContent) => {
    composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, content, null);
  };
  const empty = composer.EMPTY_COMPOSER_DRAFT.content;
  write(MESSAGE_CONTENT);
  await main.flush();
  expect(draft().content).toEqual(MESSAGE_CONTENT);
  const messageId = dispatchCaptured(renderer);
  composer.detachComposerDraftAfterDispatch(address);
  await main.flush();
  expect(draft().content).toEqual(empty);
  const send = session.sent.find(
    (frame) => frame.kind === "send" && frame.messageId === messageId,
  );
  if (send?.kind !== "send") throw new Error("expected the chat send");
  const callbacks = session.callbacks();
  const acknowledge = async (
    code: "SEND_REFUSED" | "LOCAL_STORAGE_FULL" | null,
  ) => {
    callbacks.onActionAck({
      ...base,
      kind: "actionAck",
      clientActionId: send.clientActionId,
      action: "send",
      status: code === null ? "accepted" : "rejected",
      reason: code === null ? null : "no space left on device",
      code,
      backgroundStopTaskIds: [],
      token: null,
    });
    await main.flush();
  };
  const prove = async (source: "snapshot" | "event") => {
    const message = userMessage(messageId);
    if (source === "event") {
      callbacks.onMessageAccepted({
        ...base,
        kind: "messageAccepted",
        message,
      });
    } else {
      renderer.chat.emitLegacySnapshot(
        {
          ...callbacks,
          onSnapshot(frame) {
            callbacks.onSnapshot({
              ...frame,
              snapshot: {
                ...frame.snapshot,
                chat: { ...frame.snapshot.chat, messages: [message] },
              },
            });
          },
        },
        identity,
        { pendingFallback: undefined, pendingReturn: undefined },
      );
    }
    await main.flush();
    expect(session.handle.store.getState().messages).toMatchObject([
      { messageId, message: { content: MESSAGE_CONTENT } },
    ]);
  };
  return {
    renderer,
    messageId,
    acknowledge,
    draft,
    prove,
    write,
    callbacks,
    main,
    ledger,
    empty,
    projection,
  };
}

it.each(["snapshot", "event"] as const)(
  "withdraws the untouched return when the %s proves the send",
  async (source) => {
    const { acknowledge, draft, prove, empty, main, ledger } =
      await sendDraft();
    await acknowledge(
      source === "snapshot" ? "SEND_REFUSED" : "LOCAL_STORAGE_FULL",
    );
    expect(draft().content).toEqual(MESSAGE_CONTENT);
    await prove(source);
    expect(draft().content).toEqual(empty);
    const reader = await openRenderer(main, ledger, "reader");
    expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
      empty,
    );
  },
);

it.each(["snapshot", "event"] as const)(
  "does not return a draft when the %s preceded the refusal",
  async (source) => {
    const { acknowledge, draft, prove, empty } = await sendDraft();
    await prove(source);
    await acknowledge("SEND_REFUSED");
    expect(draft().content).toEqual(empty);
  },
);

it("keeps the returned draft in the composer without proof of delivery", async () => {
  const { acknowledge, draft, main, ledger } = await sendDraft();
  await acknowledge("SEND_REFUSED");
  expect(draft().content).toEqual(MESSAGE_CONTENT);
  const reader = await openRenderer(main, ledger, "reader");
  expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
});

it("keeps a refused draft when another message has the same text", async () => {
  const { acknowledge, draft, callbacks, main } = await sendDraft();
  await acknowledge("SEND_REFUSED");
  callbacks.onMessageAccepted({
    ...base,
    kind: "messageAccepted",
    message: userMessage("another-message"),
  });
  await main.flush();
  expect(draft().content).toEqual(MESSAGE_CONTENT);
});

it.each([
  ["changed", "snapshot"],
  ["changed back", "event"],
] as const)(
  "keeps a returned draft the person %s before the %s",
  async (edit, source) => {
    const { acknowledge, draft, prove, write } = await sendDraft();
    await acknowledge("SEND_REFUSED");
    expect(draft().content).toEqual(MESSAGE_CONTENT);
    write(editedContent);
    if (edit === "changed back") write(MESSAGE_CONTENT);
    await prove(source);
    expect(draft().content).toEqual(
      edit === "changed" ? editedContent : MESSAGE_CONTENT,
    );
  },
);

it("preserves an edit the confirming window has not seen yet", async () => {
  const { acknowledge, draft, prove, main, ledger, projection } =
    await sendDraft();
  await acknowledge("SEND_REFUSED");
  const sibling = await openRenderer(main, ledger, "sibling");
  projection.hold();
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, editedContent, null);
  await main.flush();
  expect(draft().content).toEqual(MESSAGE_CONTENT);
  await prove("event");
  projection.release();
  await main.flush();
  expect(draft().content).toEqual(editedContent);
  const reader = await openRenderer(main, ledger, "reader");
  expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
    editedContent,
  );
});

it("withdraws the return when the event arrives before the desktop projects it", async () => {
  const { acknowledge, draft, prove, empty, main, projection } =
    await sendDraft();
  projection.hold();
  await acknowledge("LOCAL_STORAGE_FULL");
  expect(draft().content).toEqual(empty);
  await prove("event");
  projection.release();
  await main.flush();
  expect(draft().content).toEqual(empty);
});

it("keeps the composer empty after acceptance and replay", async () => {
  const { acknowledge, draft, prove, empty } = await sendDraft();
  await acknowledge(null);
  expect(draft().content).toEqual(empty);
  await prove("snapshot");
  expect(draft().content).toEqual(empty);
});

function windowedFrame(revision: number | null, messages: readonly Message[]) {
  const frame = windowedProofSnapshot({
    rowCount: 1,
    tailFromOrdinal: 1 - messages.length,
    tailMessages: messages,
    queue: { status: "idle", items: [] },
  });
  return { ...frame, snapshot: { ...frame.snapshot, indexRevision: revision } };
}

it("ignores a rejected same-epoch tail until the window accepts the message", async () => {
  const { acknowledge, callbacks, renderer, messageId, draft, empty, main } =
    await sendDraft();
  const state = renderer.session.handle.store.getState;
  callbacks.onWindowedSnapshot(windowedFrame(8, [userMessage("earlier")]));
  expect(state().transcriptWindow.indexRevision).toBe(8);
  await acknowledge("SEND_REFUSED");
  expect(draft().content).toEqual(MESSAGE_CONTENT);
  callbacks.onWindowedSnapshot(windowedFrame(7, [userMessage(messageId)]));
  await main.flush();
  expect(state().transcriptWindow.indexRevision).toBe(8);
  expect(state().messages).toMatchObject([{ messageId: "earlier" }]);
  expect(draft().content).toEqual(MESSAGE_CONTENT);
  callbacks.onWindowedSnapshot(windowedFrame(9, [userMessage(messageId)]));
  await main.flush();
  expect(state().transcriptWindow.indexRevision).toBe(9);
  expect(state().messages).toContainEqual(userMessage(messageId));
  expect(draft().content).toEqual(empty);
});

it("withdraws a return when the requested range alone seats the message", async () => {
  const {
    acknowledge,
    callbacks,
    renderer,
    messageId,
    draft,
    empty,
    main,
    ledger,
  } = await sendDraft();
  await acknowledge("SEND_REFUSED");
  callbacks.onConnectionStatus("closed", null, null, null);
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onWindowedSnapshot(windowedFrame(null, []));
  await main.flush();
  const { session } = renderer;
  expect(session.handle.store.getState().messages).toEqual([]);
  expect(draft().content).toEqual(MESSAGE_CONTENT);
  const range = {
    requestId: session.lastRangeRequestId(),
    epoch: 1,
    fromOrdinal: 0,
    rowIds: ["row-0"],
    messages: [userMessage(messageId)],
    events: [],
    rowContext: {},
    reachedStart: true,
    reachedEnd: true,
  };
  callbacks.onRange({
    ...base,
    kind: "range",
    range: { ...range, requestId: "unknown" },
  });
  await main.flush();
  expect(session.handle.store.getState().messages).toEqual([]);
  expect(draft().content).toEqual(MESSAGE_CONTENT);
  callbacks.onRange({ ...base, kind: "range", range });
  await main.flush();
  expect(session.handle.store.getState().messages).toMatchObject([
    { messageId },
  ]);
  expect(draft().content).toEqual(empty);
  const reader = await openRenderer(main, ledger, "reader");
  expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
    empty,
  );
});

function interruptDesktopWrite(
  renderer: Renderer,
  kind: "author-draft" | "restore-draft",
) {
  let interrupted = true;
  renderer.port.installDesktopLandingSends({
    ...renderer.landingSends,
    call(request) {
      if (interrupted && request.kind === kind) {
        return { kind: "unavailable", reason: "main did not answer" };
      }
      return renderer.landingSends.call(request);
    },
  });
  return () => {
    interrupted = false;
  };
}

it("preserves text typed back while the desktop cannot admit edits", async () => {
  const { acknowledge, renderer, draft, write, prove } = await sendDraft();
  await acknowledge("SEND_REFUSED");
  const returned = draft();
  expect(returned.content).toEqual(MESSAGE_CONTENT);
  const resume = interruptDesktopWrite(renderer, "author-draft");
  write(editedContent);
  expect(draft().content).toEqual(editedContent);
  write(MESSAGE_CONTENT);
  expect(draft().draftId).toBe(returned.draftId);
  expect(draft().draftEditId).toBeUndefined();
  resume();
  await prove("event");
  expect(draft().content).toEqual(MESSAGE_CONTENT);
});

it("withdraws on the next proof if the desktop was unavailable on the first", async () => {
  const { acknowledge, renderer, draft, prove, empty } = await sendDraft();
  await acknowledge("SEND_REFUSED");
  const resume = interruptDesktopWrite(renderer, "restore-draft");
  await prove("event");
  expect(draft().content).toEqual(MESSAGE_CONTENT);
  resume();
  await prove("snapshot");
  expect(draft().content).toEqual(empty);
});

import { expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  editedContent,
  harness,
  openRenderer,
} from "./mirrored-draft-delivery.fixture";
import {
  address,
  base,
  dispatchCaptured,
  holdComposerProjections,
  identity,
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

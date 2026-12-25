import { expect, it } from "vitest";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
} from "./mirrored-draft-delivery-test-support";

import { openChatWithMainAuth } from "./chat-draft-send-recovery.fixture";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer } = harness;

it("admits an edit and sends once while the same account is unverified, then restores on refusal", async () => {
  const { main, ledger, renderer, session } =
    await openChatWithMainAuth(harness);
  session.set({ ...session.get(), status: "unverified" });
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({ status: "unverified" });

  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  const original = renderer.composer.readComposerDraftSnapshot(address);
  expect(original.draftEditId).toEqual(expect.any(String));
  await main.flush();

  const messageId = dispatchCaptured(renderer);
  const sends = renderer.session.sent.filter((frame) => frame.kind === "send");
  expect(sends).toMatchObject([{ messageId, content: MESSAGE_CONTENT }]);
  const [wire] = sends;
  renderer.session.callbacks().onActionAck({
    ...base,
    kind: "actionAck",
    action: "send",
    status: "rejected",
    clientActionId: wire.clientActionId,
    code: "SEND_REFUSED",
    reason: "Refused",
    backgroundStopTaskIds: [],
    token: null,
  });
  await main.flush();
  const replacement = await openRenderer(main, ledger, "w2");
  const returned = replacement.composer.readComposerDraftSnapshot(address);
  expect(returned.content).toEqual(MESSAGE_CONTENT);
  expect(returned.draftId).toEqual(expect.any(String));
  expect(returned.draftId).not.toBe(original.draftId);
});

it.each(["signed-in", "unverified", "signing-in", "signed-out"])(
  "refuses stale composer edits and sends when main is %s without the editor's account",
  async (status) => {
    const { main, renderer, session } = await openChatWithMainAuth(harness);
    const source = renderer.composer.useComposerDraftStore;
    source.getState().setSnapshot(address, MESSAGE_CONTENT, null);
    await main.flush();

    switch (status) {
      case "signed-in":
        main.setSignedIn("account-b", "b@example.test");
        break;
      case "unverified":
        main.setSignedIn("account-b", "b@example.test");
        session.set({ ...session.get(), status: "unverified" });
        break;
      case "signing-in":
        main.setSigningIn();
        break;
      case "signed-out":
        main.setSignedOut();
        break;
    }
    renderer.composer.recordComposerAuthoredEdit(address);
    expect(
      renderer.composer.readComposerDraftSnapshot(address).draftEditId,
    ).toBeUndefined();
    const result = renderer.session.handle.store
      .getState()
      .sendSeededUserMessage({
        messageId: "stale-session-message",
        clientActionId: "stale-session-action",
        sender: { type: "user", userId: "account-a" },
        content: sendable(MESSAGE_CONTENT),
        settings: PICKED_SETTINGS,
        worktreeIntent: null,
        ...renderer.mirror.captureComposerDraftDeliveries(address, "host-a"),
      });
    expect(result).toBeNull();
    expect(
      renderer.session.sent.filter((frame) => frame.kind === "send"),
    ).toEqual([]);
  },
);

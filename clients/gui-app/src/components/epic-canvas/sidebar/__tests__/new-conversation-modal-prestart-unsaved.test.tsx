import { testState } from "./new-conversation-modal-test-mocks";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  MODAL_EPIC_ID,
  installModalPrestartHost,
  modalPrestart,
  mountPrestartModal,
  pressSend,
  resetModalPrestartHost,
  typeAsPerson,
} from "./new-conversation-modal-prestart-harness";

beforeEach(() => {
  installModalPrestartHost();
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  const { resetUndeliveredSendsForTests } =
    await import("@/lib/persist/undelivered-sends-port");
  resetUndeliveredSendsForTests();
  await resetModalPrestartHost();
});

it("closes the stream when the message cannot be saved, and creates nothing", async () => {
  // The real handoff store, which the shared mocks replace with one that always saves.
  vi.doUnmock("@/stores/epics/initial-chat-handoff-store");
  await mountPrestartModal();
  typeAsPerson("hello");
  const [session] = modalPrestart.client.live;
  act(() => {
    session.emitState("ready", null);
  });
  const { installDesktopUndeliveredSends } =
    await import("@/lib/persist/undelivered-sends-port");
  installDesktopUndeliveredSends({
    call: () => ({ kind: "unavailable", reason: "file unreadable" }),
    onChange: () => ({ dispose: () => undefined }),
  });

  pressSend();

  await waitFor(() => {
    expect(session.closed).toBe(true);
  });
  expect(
    await screen.findByText("Your message couldn't be saved. Try again."),
  ).toBeTruthy();
  expect(testState.createChat).not.toHaveBeenCalled();
  expect(testState.placementHostId).toBe("host-a");
  expect(
    useNewConversationModalStore.getState().draftPatchesByEpicId[MODAL_EPIC_ID]
      ?.content,
  ).toMatchObject({
    type: "doc",
    content: [{ content: [{ type: "text", text: "hello" }] }],
  });
});

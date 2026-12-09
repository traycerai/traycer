import { testState } from "./new-conversation-modal-test-mocks";
import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  MODAL_EPIC_ID as EPIC_ID,
  installModalPrestartHost,
  modalPrestart,
  mountPrestartModal,
  pressSend as submit,
  resetModalPrestartHost,
  typeAsPerson,
} from "./new-conversation-modal-prestart-harness";

const pins = modalPrestart.pins;
let client = modalPrestart.client;

beforeEach(() => {
  installModalPrestartHost();
  client = modalPrestart.client;
});

afterEach(async () => {
  cleanup();
  await resetModalPrestartHost();
});

describe("the new-conversation modal's early agent", () => {
  it("opens a chat-in-the-task stream on the first authored edit, naming the task", async () => {
    await mountPrestartModal();
    expect(client.sessions).toHaveLength(0);

    typeAsPerson("hello");

    expect(client.live).toHaveLength(1);
    expect(client.live[0].params).toMatchObject({
      epicId: EPIC_ID,
      target: { kind: "task_chat" },
      settings: { harnessId: "claude", model: "sonnet" },
    });
  });

  it("creates the chat with the stream's chat id, and closes the stream once the create settles", async () => {
    await mountPrestartModal();
    typeAsPerson("hello");
    const session = client.live[0];
    act(() => {
      session.emitState("ready", null);
    });
    const answer = Promise.withResolvers<{
      chatId: string;
      initialTurnStarted: boolean;
    }>();
    testState.createChat.mockImplementation(() => answer.promise);

    submit();

    await waitFor(() => {
      expect(testState.createChat).toHaveBeenCalledTimes(1);
    });
    expect(testState.createChat.mock.calls[0][0]).toMatchObject({
      epicId: EPIC_ID,
      chatId: session.params.chatId,
    });
    expect(session.closed).toBe(false);

    await act(async () => {
      answer.resolve({
        chatId: session.params.chatId,
        initialTurnStarted: true,
      });
      await answer.promise;
    });
    await waitFor(() => {
      expect(session.closed).toBe(true);
    });
    expect(pins.held).toBe(0);
  });

  it("closes the stream when the create fails", async () => {
    await mountPrestartModal();
    typeAsPerson("hello");
    const session = client.live[0];
    act(() => {
      session.emitState("ready", null);
    });
    testState.createChat.mockRejectedValue(new Error("the host said no"));

    submit();

    await waitFor(() => {
      expect(session.closed).toBe(true);
    });
  });

  it("closes the stream, and releases its transport retain, when the Send throws after taking the chat id and before the create", async () => {
    await mountPrestartModal();
    typeAsPerson("hello");
    const session = client.live[0];
    act(() => {
      session.emitState("ready", null);
    });
    expect(pins.held).toBe(1);
    // The write the Send makes just before it dispatches the create.
    const titleWriteError = new Error("the title write failed");
    testState.titleWriteError = titleWriteError;
    // The Send is async, so its throw rejects the promise the composer drops;
    // the workspace's vitest config ignores unhandled errors, so this capture
    // is what proves the Send threw.
    const raised: unknown[] = [];
    const onRejection = (reason: unknown) => raised.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      submit();
      await waitFor(() => {
        expect(raised).toEqual([titleWriteError]);
      });

      expect(session.closed).toBe(true);
      expect(pins.held).toBe(0);
      expect(testState.createChat).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", onRejection);
      testState.titleWriteError = null;
    }
  });

  it("creates with the chat id of a stream the host has not answered, and keeps it open until the create settles", async () => {
    await mountPrestartModal();
    typeAsPerson("hello");
    const session = client.live[0];
    const answer = Promise.withResolvers<{
      chatId: string;
      initialTurnStarted: boolean;
    }>();
    testState.createChat.mockImplementation(() => answer.promise);

    submit();

    await waitFor(() => {
      expect(testState.createChat).toHaveBeenCalledTimes(1);
    });
    expect(testState.createChat.mock.calls[0][0]).toMatchObject({
      epicId: EPIC_ID,
      chatId: session.params.chatId,
    });
    expect(session.closed).toBe(false);

    await act(async () => {
      answer.resolve({
        chatId: session.params.chatId,
        initialTurnStarted: true,
      });
      await answer.promise;
    });
    await waitFor(() => {
      expect(session.closed).toBe(true);
    });
  });

  it("holds no agent while a sandbox is staged", async () => {
    act(() => {
      useStagedSandboxStore
        .getState()
        .stage(newConversationSurfaceKey(EPIC_ID), STAGED_NEW_TARGET);
    });
    await mountPrestartModal();

    typeAsPerson("hello");

    expect(client.sessions).toHaveLength(0);
  });

  it("closes the stream when a sandbox is staged after typing", async () => {
    await mountPrestartModal();
    typeAsPerson("hello");
    const session = client.live[0];

    act(() => {
      useStagedSandboxStore
        .getState()
        .stage(newConversationSurfaceKey(EPIC_ID), STAGED_NEW_TARGET);
    });

    expect(session.closed).toBe(true);
    expect(client.live).toHaveLength(0);
  });
});

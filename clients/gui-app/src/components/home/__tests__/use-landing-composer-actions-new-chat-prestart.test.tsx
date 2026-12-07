import {
  setupLandingComposerActions,
  landingMocks,
  createdEpicIdFromRequests,
  deferred,
  foldedChatIdFromCreateEpicPayload,
} from "./use-landing-composer-actions.fixture";
import {
  PRESTART_SURFACE,
  acknowledgePrestart as acknowledge,
  installPrestartHost,
  openPrestartedStream,
  prestartHost,
  removePrestartHost,
} from "./landing-prestart-harness";

import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import { closeAllNewChatPrestarts } from "@/lib/epics/new-chat-prestart";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";

const DRAFT_ID = "draft-prestart";

function startPrestartedDraft() {
  useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
  return openPrestartedStream(DRAFT_ID);
}

function createCall(): { epicId: string; chatId: string | null } {
  const call = landingMocks.request.mock.calls.find(
    (entry) => entry[0] === "epic.create",
  );
  return {
    epicId: createdEpicIdFromRequests(),
    chatId:
      call === undefined ? null : foldedChatIdFromCreateEpicPayload(call[1]),
  };
}

describe("the Start page's early agent through Send", () => {
  setupLandingComposerActions();

  beforeEach(() => {
    installPrestartHost();
  });

  afterEach(() => {
    cleanup();
    closeAllNewChatPrestarts();
    removePrestartHost();
  });

  it("opens on the first edit for the launch the toolbar and workspace would send", () => {
    const { session } = startPrestartedDraft();

    expect(prestartHost.client.live).toEqual([session]);
    expect(session.params).toMatchObject({
      target: { kind: "new_task" },
      settings: {
        harnessId: "codex",
        model: "gpt-5-codex",
        reasoningEffort: "high",
        permissionMode: "supervised",
      },
    });
  });

  describe("a dispatched create", () => {
    const outcomes: ReadonlyArray<[string, () => Promise<unknown>]> = [
      ["succeeds", () => Promise.resolve({ roomInfo: null })],
      [
        "is refused",
        () =>
          Promise.resolve({
            roomInfo: null,
            refusal: {
              kind: "local-store-unavailable",
              message: "Unable to create epic.",
              remedy: "Retry.",
            },
          }),
      ],
      ["fails", () => Promise.reject(new Error("the host said no"))],
      [
        "loses its answer",
        () =>
          Promise.reject(
            new HostTransportFailureError({
              code: "RPC_ERROR",
              message: "WebSocket closed before next frame",
              requestId: "lost",
              method: "epic.create",
              fatalDetails: null,
            }),
          ),
      ],
    ];

    it.each(outcomes)(
      "names the stream's ids, keeps the stream open until it settles, and closes it when it %s",
      async (_name, answer) => {
        const { harness, session } = startPrestartedDraft();
        acknowledge(session);
        const gate = deferred<void>();
        const dispatched = deferred<void>();
        landingMocks.request.mockImplementation(async (method) => {
          if (method !== "epic.create") return {};
          dispatched.resolve();
          await gate.promise;
          return answer();
        });

        harness.send(null);
        await dispatched.promise;

        expect(createCall()).toEqual({
          epicId: session.params.epicId,
          chatId: session.params.chatId,
        });
        expect(session.closed).toBe(false);

        gate.resolve();
        await waitFor(() => {
          expect(session.closed).toBe(true);
        });
        expect(prestartHost.pins.held).toBe(0);
        harness.queryClient.clear();
      },
    );
  });

  it("creates with fresh ids, and closes the stream at once, when the host has not acknowledged it", async () => {
    const { harness, session } = startPrestartedDraft();
    const dispatched = deferred<void>();
    landingMocks.request.mockImplementation((method) => {
      if (method === "epic.create") dispatched.resolve();
      return new Promise(() => undefined);
    });

    harness.send(null);
    await dispatched.promise;

    expect(session.closed).toBe(true);
    const { epicId, chatId } = createCall();
    expect(epicId).not.toBe(session.params.epicId);
    expect(chatId).not.toBe(session.params.chatId);
    harness.queryClient.clear();
  });

  it("closes the stream when the create is not started because the draft closed first", async () => {
    const { harness, session } = startPrestartedDraft();
    acknowledge(session);
    // The first write the Send makes after taking the ids.
    const stop = useInitialChatHandoffStore.subscribe(() => {
      draftRuntimeRegistry.getOrHydrate(DRAFT_ID)?.close();
    });

    harness.send(null);

    await waitFor(() => {
      expect(session.closed).toBe(true);
    });
    expect(
      landingMocks.request.mock.calls.filter(
        (call) => call[0] === "epic.create",
      ),
    ).toEqual([]);
    stop();
    harness.queryClient.clear();
  });

  it("closes the stream, and releases its transport retain, when the Send throws after taking its ids and before the create", async () => {
    const { harness, session } = startPrestartedDraft();
    acknowledge(session);
    expect(prestartHost.pins.held).toBe(1);
    // The first write the Send makes after taking the ids.
    const stop = useInitialChatHandoffStore.subscribe(() => {
      throw new Error("the handoff write failed");
    });
    const failures: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      failures.push(reason);
    };
    process.on("unhandledRejection", onRejection);

    try {
      harness.send(null);
    } catch {
      // A synchronous throw reaches here; an async one reaches the listener.
    }

    await waitFor(() => {
      expect(session.closed).toBe(true);
    });
    expect(prestartHost.pins.held).toBe(0);
    expect(
      landingMocks.request.mock.calls.filter(
        (call) => call[0] === "epic.create",
      ),
    ).toEqual([]);
    stop();
    process.off("unhandledRejection", onRejection);
    harness.queryClient.clear();
  });

  it("closes the stream when the draft is cleared", () => {
    const { harness, session, toolbarStore } = startPrestartedDraft();

    harness.update({
      draftId: DRAFT_ID,
      toolbarStore,
      hasSubmittableContent: false,
      closed: false,
    });

    expect(session.closed).toBe(true);
    expect(prestartHost.pins.held).toBe(0);
  });

  it("closes the stream when the draft is closed", () => {
    const { harness, session, toolbarStore } = startPrestartedDraft();

    harness.update({
      draftId: DRAFT_ID,
      toolbarStore,
      hasSubmittableContent: true,
      closed: true,
    });

    expect(session.closed).toBe(true);
  });

  it("closes the stream when a sandbox is staged", () => {
    const { session } = startPrestartedDraft();

    act(() => {
      useStagedSandboxStore
        .getState()
        .stage(PRESTART_SURFACE, STAGED_NEW_TARGET);
    });

    expect(session.closed).toBe(true);
    expect(prestartHost.client.live).toEqual([]);
  });
});

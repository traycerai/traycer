import {
  setupLandingComposerActions,
  landingMocks,
  createdEpicIdFromRequests,
  deferred,
  foldedChatIdFromCreateEpicPayload,
  jsonContentForPrompt,
  setGlobalWorkspaceFolders,
  SUBMITTED_PROMPT,
  TEST_HOST_ID,
} from "./use-landing-composer-actions.fixture";
import {
  answerFolderSummaries,
  gitFolderSummary,
  plainFolderSummary,
} from "./folder-summary-fixtures";
import {
  PRESTART_SURFACE,
  createPrestartToolbarStore,
  installPrestartHost,
  mountPrestartHarness,
  openPrestartedStream,
  prestartHost,
  removePrestartHost,
} from "./landing-prestart-harness";

import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import {
  NEW_TASK_PRESTART_TARGET,
  closeAllNewChatPrestarts,
  takeNewChatLaunchIds,
} from "@/lib/epics/new-chat-prestart";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { toast } from "sonner";

const DRAFT_ID = "draft-prestart";

/** A draft in `folders` before any folder summary answers. */
function mountDraftIn(
  folders: ReadonlyArray<string>,
  primaryPath: string | null,
) {
  setGlobalWorkspaceFolders({
    folders,
    folderInfoByPath: Object.fromEntries(
      folders.map((path) => [
        path,
        { path, name: path, repoIdentifier: null, hostId: TEST_HOST_ID },
      ]),
    ),
    primaryPath,
  });
  useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
  return mountPrestartHarness({
    draftId: DRAFT_ID,
    toolbarStore: createPrestartToolbarStore(),
    hasSubmittableContent: true,
    closed: false,
  });
}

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

  it("takes matching stream ids without committing the landing composer again", () => {
    const { harness, session, toolbarStore } = startPrestartedDraft();
    const before = harness.composerCommits();

    act(() => {
      const ids = takeNewChatLaunchIds(DRAFT_ID, TEST_HOST_ID, {
        target: NEW_TASK_PRESTART_TARGET,
        settings: buildChatRunSettings(toolbarStore.getState()),
        workspaceMode: session.params.workspaceMode,
        worktreeIntent: null,
        workspaceFolders: [],
      });
      expect(ids.epicId).toBe(session.params.epicId);
      expect(ids.chatId).toBe(session.params.chatId);
    });

    expect(harness.composerCommits()).toBe(before);
    expect(session.closed).toBe(false);
    act(() => {
      closeAllNewChatPrestarts();
    });
    expect(session.closed).toBe(true);
    expect(prestartHost.pins.held).toBe(0);
  });

  it("sends both plain folders as primary-first Local rows from the prestart intent", async () => {
    const harness = mountDraftIn(["/work/notes", "/work/app"], "/work/app");
    harness.edit();
    expect(prestartHost.client.sessions).toEqual([]);

    act(() => {
      answerFolderSummaries(harness.queryClient, TEST_HOST_ID, [
        plainFolderSummary("/work/notes"),
        plainFolderSummary("/work/app"),
      ]);
    });

    expect(prestartHost.client.sessions).toHaveLength(1);
    const [session] = prestartHost.client.live;
    expect(session.params.worktreeIntent).toEqual({
      entries: [
        {
          kind: "local",
          workspacePath: "/work/app",
          repoIdentifier: null,
          isPrimary: true,
        },
        {
          kind: "local",
          workspacePath: "/work/notes",
          repoIdentifier: null,
          isPrimary: false,
        },
      ],
    });
    const dispatched = deferred<void>();
    landingMocks.request.mockImplementation((method) => {
      if (method === "epic.create") dispatched.resolve();
      return new Promise(() => undefined);
    });

    harness.send(null);
    await dispatched.promise;

    expect(createCall()).toEqual({
      epicId: session.params.epicId,
      chatId: session.params.chatId,
    });
    expect(
      landingMocks.request.mock.calls.find(
        (call) => call[0] === "epic.create",
      )?.[1],
    ).toMatchObject({
      chat: { worktreeIntent: session.params.worktreeIntent },
      workspaces: [
        { workspacePath: "/work/app" },
        { workspacePath: "/work/notes" },
      ],
    });
    harness.queryClient.clear();
  });

  it("sends a single plain folder as the primary Local row without prestart", async () => {
    const harness = mountDraftIn(["/work/notes"], "/work/notes");

    act(() => {
      answerFolderSummaries(harness.queryClient, TEST_HOST_ID, [
        plainFolderSummary("/work/notes"),
      ]);
    });
    expect(prestartHost.client.sessions).toEqual([]);

    const dispatched = deferred<void>();
    landingMocks.request.mockImplementation((method) => {
      if (method === "epic.create") dispatched.resolve();
      return new Promise(() => undefined);
    });

    harness.send(null);
    await dispatched.promise;

    expect(
      landingMocks.request.mock.calls.find(
        (call) => call[0] === "epic.create",
      )?.[1],
    ).toMatchObject({
      chat: {
        worktreeIntent: {
          entries: [
            {
              kind: "local",
              workspacePath: "/work/notes",
              repoIdentifier: null,
              isPrimary: true,
            },
          ],
        },
      },
      workspaces: [{ workspacePath: "/work/notes" }],
    });
    harness.queryClient.clear();
  });

  it("starts nothing for a git draft until its folder summary answers, then an agent on its worktree intent", () => {
    const harness = mountDraftIn(["/work/app"], null);
    harness.edit();
    expect(prestartHost.client.sessions).toEqual([]);

    act(() => {
      answerFolderSummaries(harness.queryClient, TEST_HOST_ID, [
        gitFolderSummary("/work/app"),
      ]);
    });

    expect(
      prestartHost.client.sessions.map(
        (session) => session.params.worktreeIntent,
      ),
    ).toEqual([
      expect.objectContaining({
        entries: [
          expect.objectContaining({
            kind: "worktree",
            workspacePath: "/work/app",
          }),
        ],
      }),
    ]);
    harness.queryClient.clear();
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

  it("closes the stream when the create is not started because the draft closed first", async () => {
    const { harness, session } = startPrestartedDraft();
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

  it("refuses a failed handoff write, retains the submitted draft and closes its stream", () => {
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    useLandingDraftStore
      .getState()
      .setDraftContent(DRAFT_ID, jsonContentForPrompt(SUBMITTED_PROMPT), null);
    const { harness, session } = openPrestartedStream(DRAFT_ID);
    expect(prestartHost.pins.held).toBe(1);
    // The first write the Send makes after taking the ids.
    const stop = useInitialChatHandoffStore.subscribe(() => {
      throw new Error("the handoff write failed");
    });
    const settled = vi.fn();
    try {
      harness.send(settled);

      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't create task.",
        expect.objectContaining({
          description: "Your message couldn't be saved. Try again.",
        }),
      );
      expect(settled).toHaveBeenCalledWith(false);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === DRAFT_ID)?.content,
      ).toEqual(jsonContentForPrompt(SUBMITTED_PROMPT));
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs).filter(
          (handoff) => handoff.epicId === session.params.epicId,
        ),
      ).toEqual([]);
      expect(session.closed).toBe(true);
      expect(prestartHost.client.live).toEqual([]);
      expect(prestartHost.pins.held).toBe(0);
      expect(
        landingMocks.request.mock.calls.filter(
          (call) => call[0] === "epic.create",
        ),
      ).toEqual([]);
    } finally {
      stop();
      harness.queryClient.clear();
    }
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

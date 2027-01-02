/** A message waiting for its sandbox while that sandbox changes owner. */
import {
  answerHost,
  answerSandboxRows,
  CODEX_DOWNLOADING,
  CODEX_READY,
  createChatCalls,
  installImmediateExclusiveLocks,
  installLocksAndHydrateComposer,
  listAnswers,
  mocks,
  mount,
  mountInChat,
  PERSONAL_ENVIRONMENT_ID,
  reloadPendingSandboxStores,
  RESUME_TARGET,
  SANDBOX_HOST,
  SANDBOX_ID,
  seed,
  SEEDED,
  SEND_ID,
  sessionBridge,
  TEAM_TARGET,
  waitForCreateChats,
} from "./pending-sandbox-send-fixture";
import { createMessageSessionHarness } from "./message-session-harness";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import { act, screen, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { COMPOSER_DRAFTS_KEY } from "@traycer-clients/shared/draft-entry-operations";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import {
  resumePendingSandboxMessageReturn,
  type ReturnedPendingSandboxSend,
  returnPendingSandboxMessage,
} from "@/lib/sandboxes/pending-sandbox-send";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
  sandboxHostEntryWithoutOwner,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  closeQueueEditStaging,
  openQueueEditStaging,
  queueEditStagingKey,
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  pendingSendSurfaceKey,
  type PendingSandboxSend,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";

const shown = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("@/lib/reportable-error-toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/reportable-error-toast")>()),
  reportableWarningToast: (line: string) => void shown.lines.push(line),
}));

const saving = vi.hoisted(() => ({ refused: false, tries: 0 }));
vi.mock("@/stores/chats/unsent-message-store", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/chats/unsent-message-store")
    >();
  return {
    ...actual,
    moveToUnsentMessages: (
      message: Parameters<typeof actual.moveToUnsentMessages>[0],
    ) => {
      saving.tries++;
      return !saving.refused && actual.moveToUnsentMessages(message);
    },
  };
});

/** What a return answers in place of its own run. */
const back = vi.hoisted(() => ({
  answer: null as ReturnedPendingSandboxSend | null,
  asked: 0,
}));
vi.mock("@/lib/sandboxes/pending-sandbox-send", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/sandboxes/pending-sandbox-send")
    >();
  const forced = (): ReturnedPendingSandboxSend | null => {
    back.asked += 1;
    return back.answer;
  };
  return {
    ...actual,
    returnPendingSandboxSend: (id: string) =>
      forced() ?? actual.returnPendingSandboxSend(id),
    returnPendingSandboxSendToSandbox: (
      ...args: Parameters<typeof actual.returnPendingSandboxSendToSandbox>
    ) => forced() ?? actual.returnPendingSandboxSendToSandbox(...args),
    returnPendingSandboxMessage: (
      ...args: Parameters<typeof actual.returnPendingSandboxMessage>
    ) => {
      const answer = forced();
      return answer === null
        ? actual.returnPendingSandboxMessage(...args)
        : Promise.resolve(answer);
    },
  };
});

const NOT_BACK: readonly ReturnedPendingSandboxSend[] = [
  { kind: "dispatching" },
  { kind: "none" },
];

/** Longer than any wait after which a create is tried or looked up again. */
const PAST_EVERY_RETRY_MS = 60_000;

const PERSONAL = sandboxHostEntry(SANDBOX_HOST, null);
const TEAM = sandboxHostEntry(SANDBOX_HOST, { id: "team-1", name: "Team" });
const UNREADABLE = sandboxHostEntryWithoutOwner(SANDBOX_HOST);
const CHAT = { epicId: "epic-1", chatId: "existing-chat" };

const QUEUE_EDIT = queueEditStagingKey(SANDBOX_HOST, CHAT.epicId, CHAT.chatId, {
  queueItemId: "queued-1",
  sessionId: "edit-1",
});

const TYPED = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "typed since" }] },
  ],
};

const waiting = () => usePendingSandboxSendStore.getState().sends[SEND_ID];
const newChatDraft = () =>
  useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];

beforeEach(() => {
  shown.lines.length = 0;
  saving.tries = 0;
  back.answer = null;
  back.asked = 0;
  installHostDirectoryRows([PERSONAL]);
});
afterEach(() => {
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
  resetHostDirectoryRows();
});

describe("a new chat's message", () => {
  beforeEach(() => {
    onTestFinished(installImmediateExclusiveLocks());
  });

  function waitsForItsAgent(): void {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();
    expect(createChatCalls()).toEqual([]);
  }

  it("goes back to the new chat's box with its settings, and says why once", async () => {
    waitsForItsAgent();
    act(() => {
      installHostDirectoryRows([TEAM]);
      answerHost(SANDBOX_HOST, CODEX_READY);
    });

    await waitFor(() =>
      expect(newChatDraft()).toMatchObject({
        content: MESSAGE_CONTENT,
        settings: PICKED_SETTINGS,
      }),
    );
    expect(waiting()).toBeUndefined();
    expect(createChatCalls()).toEqual([]);
    expect(shown.lines).toEqual([HOST_OWNER_CHANGED_MESSAGE]);
  });

  it.each(NOT_BACK)(
    "says nothing when it is $kind, not back",
    async (answer) => {
      waitsForItsAgent();
      back.answer = answer;
      act(() => {
        installHostDirectoryRows([TEAM]);
        answerHost(SANDBOX_HOST, CODEX_READY);
      });
      await waitFor(() => expect(back.asked).toBeGreaterThan(0));

      expect(waiting().content).toEqual(MESSAGE_CONTENT);
      expect(shown.lines).toEqual([]);
    },
  );

  it.each([
    { owner: "the same", row: PERSONAL },
    { owner: "not readable", row: UNREADABLE },
  ])("is sent when the owner is $owner", async ({ row }) => {
    waitsForItsAgent();
    act(() => {
      installHostDirectoryRows([row]);
      answerHost(SANDBOX_HOST, CODEX_READY);
    });

    await waitForCreateChats(1);
    expect(shown.lines).toEqual([]);
  });

  it("is sent to the team sandbox it was chosen for", async () => {
    installHostDirectoryRows([
      sandboxHostEntry(SANDBOX_HOST, { id: "team-9", name: "Acme" }),
    ]);
    seed({ ...SEEDED, target: TEAM_TARGET });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitForCreateChats(1);
  });

  it.each([
    { owner: "another", row: TEAM, creates: 0 },
    { owner: "the same", row: PERSONAL, creates: 1 },
  ])(
    "asked for and still queued, is known to be unsent under $owner owner",
    async ({ row, creates }) => {
      const queued = Promise.withResolvers<void>();
      const asked: boolean[] = [];
      mocks.beforeCreateIssue = (issueCurrent) => {
        // The queue asks once, and again as it hands the create over.
        asked.push(issueCurrent());
        return queued.promise;
      };
      waitsForItsAgent();
      act(() => answerHost(SANDBOX_HOST, CODEX_READY));
      await waitFor(() => expect(asked).toEqual([true]));
      act(() => {
        installHostDirectoryRows([row]);
        queued.resolve();
      });
      await waitFor(() =>
        expect(
          createChatCalls().length > 0 ||
            !Object.hasOwn(
              usePendingSandboxSendStore.getState().sends,
              SEND_ID,
            ),
        ).toBe(true),
      );

      expect(createChatCalls()).toHaveLength(creates);
      expect(newChatDraft()?.content ?? null).toEqual(
        creates === 0 ? MESSAGE_CONTENT : null,
      );
      expect(shown.lines).toEqual(
        creates === 0 ? [HOST_OWNER_CHANGED_MESSAGE] : [],
      );
    },
  );

  it("says so once its capture is saved to Drafts, when its box holds newer text", async () => {
    const capture: BrowserAnnotationRecord = {
      kind: "browser-annotation",
      annotationId: "capture-1",
      source: {
        kind: "canvas",
        artifactId: "board-1",
        artifactTitle: "Board",
        boardPath: "board.html",
        canvasPage: null,
      },
      capturedAt: 1,
      comment: "Check this element",
      counts: { elements: 0, regions: 1, strokes: 0 },
      elements: [],
      imageFileName: null,
      imageHash: null,
      droppedElementCount: 0,
    };
    seed({
      ...SEEDED,
      send: {
        request: {
          kind: "chat",
          parentId: null,
          placement: null,
          browserAnnotations: [capture],
        },
      },
    });
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();
    useNewConversationModalStore.getState().setContent("epic-1", TYPED);
    const atSave: number[] = [];
    onTestFinished(
      useLandingDraftStore.subscribe(({ drafts }) => {
        if (drafts.length > 0) atSave.push(shown.lines.length);
      }),
    );
    act(() => {
      installHostDirectoryRows([TEAM]);
      answerHost(SANDBOX_HOST, CODEX_READY);
    });
    expect(shown.lines).toEqual([]);

    await waitFor(() => expect(waiting()).toBeUndefined());
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(newChatDraft()?.content).toEqual(TYPED);
    expect(atSave[0]).toBe(0);
    expect(shown.lines).toEqual([HOST_OWNER_CHANGED_MESSAGE]);
  });

  it("is known to be unsent when its checked create fails before any transport takes it", async () => {
    const queued = Promise.withResolvers<void>();
    const asked: boolean[] = [];
    mocks.beforeCreateIssue = (issueCurrent) => {
      asked.push(issueCurrent());
      return queued.promise;
    };
    waitsForItsAgent();
    act(() => answerHost(SANDBOX_HOST, CODEX_READY));
    await waitFor(() => expect(asked).toEqual([true]));
    act(() => {
      installHostDirectoryRows([TEAM]);
      queued.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "The connection closed before the request was sent.",
          requestId: "not-sent",
          method: "epic.createChat",
          fatalDetails: null,
        }),
      );
    });

    await waitFor(() =>
      expect(newChatDraft()?.content ?? null).toEqual(MESSAGE_CONTENT),
    );
    expect(createChatCalls()).toEqual([]);
    expect(shown.lines).toEqual([HOST_OWNER_CHANGED_MESSAGE]);
  });

  it("is known to be unsent when the host made nothing of it and its second try is stopped", async () => {
    const upload = Promise.withResolvers<void>();
    mocks.createChatMissingAttachmentRetry = upload.promise;
    waitsForItsAgent();
    act(() => answerHost(SANDBOX_HOST, CODEX_READY));
    await waitForCreateChats(1);
    act(() => {
      installHostDirectoryRows([TEAM]);
      upload.resolve();
    });

    await waitFor(() =>
      expect(newChatDraft()?.content ?? null).toEqual(MESSAGE_CONTENT),
    );
    expect(createChatCalls()).toHaveLength(1);
    expect(shown.lines).toEqual([HOST_OWNER_CHANGED_MESSAGE]);
  });

  it("stays unconfirmed, with today's words, when its create may have arrived", async () => {
    mocks.createChatError = new Error("The reply was lost.");
    waitsForItsAgent();
    act(() => answerHost(SANDBOX_HOST, CODEX_READY));
    await waitForCreateChats(1);
    await waitFor(() =>
      expect(
        screen.getByTestId("pending-sandbox-dispatch").textContent,
      ).toContain("Couldn't confirm the bot was created."),
    );
    act(() => {
      installHostDirectoryRows([TEAM]);
      answerHost(SANDBOX_HOST, CODEX_READY);
    });

    await act(() => vi.advanceTimersByTimeAsync(PAST_EVERY_RETRY_MS));
    expect(createChatCalls()).toHaveLength(1);
    expect(waiting().content).toEqual(MESSAGE_CONTENT);
    expect(
      screen.getByTestId("pending-sandbox-dispatch").textContent,
    ).toContain("Couldn't confirm the bot was created.");
    expect(newChatDraft()?.content ?? null).toBeNull();
    expect(shown.lines).toEqual([]);
  });
});

describe("a message for a chat whose sandbox is waking", () => {
  beforeEach(async () => {
    onTestFinished(await installLocksAndHydrateComposer());
  });

  function seedsInChat(
    returnRequested: PendingSandboxSend["returnRequested"],
    worktreeIntent: WorktreeIntent | null,
  ) {
    const row = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "awake",
      guestConfigured: true,
      phase: "ready",
      environmentId: PERSONAL_ENVIRONMENT_ID,
    });
    seed({
      ...SEEDED,
      target: RESUME_TARGET,
      send: {
        request: { kind: "message", chatId: CHAT.chatId, worktreeIntent },
        ...(returnRequested === undefined ? {} : { returnRequested }),
      },
    });
    return row;
  }

  function waitsInChat(
    returnRequested: PendingSandboxSend["returnRequested"],
    worktreeIntent: WorktreeIntent | null,
  ): void {
    const row = seedsInChat(returnRequested, worktreeIntent);
    mocks.wake.mockResolvedValue({ kind: "awake" });
    answerSandboxRows([row], Date.now() + 60_000);
    mocks.listSandboxes.mockResolvedValue(listAnswers([row]));
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mountInChat();
  }

  it.each(NOT_BACK)(
    "says nothing when it is $kind, not back",
    async (answer) => {
      waitsInChat(undefined, null);
      back.answer = answer;
      act(() => {
        installHostDirectoryRows([TEAM]);
        answerHost(SANDBOX_HOST, CODEX_READY);
      });
      await waitFor(() => expect(back.asked).toBeGreaterThan(0));
      await act(() => vi.advanceTimersByTimeAsync(0));

      expect(waiting().content).toEqual(MESSAGE_CONTENT);
      expect(shown.lines).toEqual([]);
    },
  );

  it("stays in the chat as not sent when another tab has typed in its box", async () => {
    const slot = () =>
      Object.entries(localStorage).filter(
        ([key, value]) =>
          key.includes(COMPOSER_DRAFTS_KEY) && value.includes("typed since"),
      );
    useComposerDraftStore.getState().setSnapshot(CHAT, TYPED, null);
    await waitFor(() => expect(slot()).toHaveLength(1));
    const [[slotKey, typedInOtherTab]] = slot();
    useComposerDraftStore.getState().clearDraft(CHAT);
    await waitFor(() => expect(slot()).toEqual([]));
    waitsInChat(undefined, null);
    // This tab has not heard of it.
    localStorage.setItem(slotKey, typedInOtherTab);
    act(() => {
      installHostDirectoryRows([TEAM]);
      answerHost(SANDBOX_HOST, CODEX_READY);
    });

    await waitFor(() => expect(waiting()).toBeUndefined());
    expect(localStorage.getItem(slotKey)).toBe(typedInOtherTab);
    expect(
      Object.values(useUnsentMessageStore.getState().messages),
    ).toMatchObject([{ content: MESSAGE_CONTENT }]);
  });

  it.each([
    {
      box: "is free",
      take: () => undefined,
      holds: readComposerDraftSnapshot(CHAT).content,
    },
    {
      box: "holds another draft",
      take: () =>
        useComposerDraftStore.getState().setSnapshot(CHAT, TYPED, null),
      holds: TYPED,
    },
    {
      box: "has a queued message open",
      take: () => openQueueEditStaging(QUEUE_EDIT),
      holds: readComposerDraftSnapshot(CHAT).content,
    },
  ])("stays in the chat as not sent when its box $box", async (box) => {
    onTestFinished(() => closeQueueEditStaging(QUEUE_EDIT));
    waitsInChat(undefined, null);
    box.take();
    act(() => {
      installHostDirectoryRows([TEAM]);
      answerHost(SANDBOX_HOST, CODEX_READY);
    });
    await waitFor(() => expect(waiting()).toBeUndefined());

    expect(
      Object.values(useUnsentMessageStore.getState().messages),
    ).toMatchObject([
      {
        ...CHAT,
        content: MESSAGE_CONTENT,
        settings: PICKED_SETTINGS,
        reason: HOST_OWNER_CHANGED_MESSAGE,
      },
    ]);
    expect(readComposerDraftSnapshot(CHAT).content).toEqual(box.holds);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(shown.lines).toEqual([]);
  });

  const folders = (workspacePath: string): WorktreeIntent => ({
    entries: [
      { kind: "local", workspacePath, repoIdentifier: null, isPrimary: true },
    ],
  });
  it.each([
    { picked: "nothing", newer: null },
    { picked: "other folders", newer: folders("/newer") },
  ])(
    "keeps its folders, with $picked picked for the next message",
    async ({ newer }) => {
      const key: WorktreeStagingKey = {
        surface: "owner",
        hostId: SANDBOX_HOST,
        epicId: CHAT.epicId,
        ownerKind: "chat",
        ownerId: CHAT.chatId,
      };
      const { setIntent, resetForTests } =
        useWorktreeIntentStagingStore.getState();
      onTestFinished(resetForTests);
      setIntent(key, folders("/repo"));
      waitsInChat(undefined, folders("/repo"));
      useComposerDraftStore.getState().setSnapshot(CHAT, TYPED, null);
      if (newer !== null) setIntent(key, newer);
      act(() => {
        installHostDirectoryRows([TEAM]);
        answerHost(SANDBOX_HOST, CODEX_READY);
      });
      await waitFor(() => expect(waiting()).toBeUndefined());

      expect(
        Object.values(useUnsentMessageStore.getState().messages),
      ).toMatchObject([{ worktreeIntent: folders("/repo") }]);
      expect(readStagedWorktreeIntent(key)).toEqual(newer);
    },
  );

  it("still stays in the chat when it is finished later, with no owner to read", async () => {
    waitsInChat(undefined, null);
    useComposerDraftStore.getState().setSnapshot(CHAT, TYPED, null);
    saving.refused = true;
    onTestFinished(() => {
      saving.refused = false;
    });
    act(() => {
      installHostDirectoryRows([TEAM]);
      answerHost(SANDBOX_HOST, CODEX_READY);
    });
    await waitFor(() => expect(saving.tries).toBeGreaterThan(0));
    expect(waiting().content).toEqual(MESSAGE_CONTENT);

    saving.refused = false;
    act(() => installHostDirectoryRows([UNREADABLE]));
    await act(() => resumePendingSandboxMessageReturn(SEND_ID));

    expect(waiting()).toBeUndefined();
    expect(
      Object.values(useUnsentMessageStore.getState().messages),
    ).toMatchObject([
      { content: MESSAGE_CONTENT, reason: HOST_OWNER_CHANGED_MESSAGE },
    ]);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("stays in the box when it was already there before the owner changed", async () => {
    seedsInChat({ saveInDrafts: false, destination: null }, null);
    await ownsTheSend();
    const source = waiting();
    await act(() => resumePendingSandboxMessageReturn(SEND_ID));
    expect(readComposerDraftSnapshot(CHAT).content).toEqual(MESSAGE_CONTENT);
    expect(waiting()).toBeUndefined();

    // As a window that closed before the send was ended leaves it.
    usePendingSandboxSendStore.setState({ sends: { [SEND_ID]: source } });
    installHostDirectoryRows([TEAM]);
    await act(() => resumePendingSandboxMessageReturn(SEND_ID));
    expect(waiting()).toBeUndefined();
    expect(readComposerDraftSnapshot(CHAT).content).toEqual(MESSAGE_CONTENT);
    expect(useUnsentMessageStore.getState().messages).toEqual({});
  });

  it("stays in the chat when its box was taken before it got there, with no owner to read", async () => {
    installHostDirectoryRows([UNREADABLE]);
    useComposerDraftStore.getState().setSnapshot(CHAT, TYPED, null);
    waitsInChat({ saveInDrafts: false, inChat: true, destination: null }, null);

    await waitFor(() => expect(waiting()).toBeUndefined());
    expect(
      Object.values(useUnsentMessageStore.getState().messages),
    ).toHaveLength(1);
    expect(readComposerDraftSnapshot(CHAT).content).toEqual(TYPED);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  async function ownsTheSend(): Promise<void> {
    const ownership = holdPendingSandboxSendOwnership(SEND_ID);
    onTestFinished(ownership.release);
    expect(await ownership.ready).toBe(true);
  }

  it("stays in the chat when its owner changed after it was already going back", async () => {
    seedsInChat(undefined, null);
    await ownsTheSend();
    const { beginReturn } = usePendingSandboxSendStore.getState();
    expect(beginReturn(SEND_ID, false, null, false)).toBe(true);
    installHostDirectoryRows([TEAM]);
    expect(beginReturn(SEND_ID, true, null, true)).toBe(true);
    await reloadPendingSandboxStores();
    expect(waiting().returnRequested).toMatchObject({ inChat: true });

    installHostDirectoryRows([UNREADABLE]);
    useComposerDraftStore.getState().setSnapshot(CHAT, TYPED, null);
    await act(() => resumePendingSandboxMessageReturn(SEND_ID));
    expect(waiting()).toBeUndefined();
    expect(
      Object.values(useUnsentMessageStore.getState().messages),
    ).toMatchObject([
      { content: MESSAGE_CONTENT, reason: HOST_OWNER_CHANGED_MESSAGE },
    ]);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("keeps a recorded return to Drafts when its owner changes after", async () => {
    seedsInChat(undefined, null);
    await ownsTheSend();
    const { beginReturn } = usePendingSandboxSendStore.getState();
    expect(beginReturn(SEND_ID, true, null, false)).toBe(true);
    expect(beginReturn(SEND_ID, false, null, true)).toBe(true);
    expect(waiting().returnRequested).toEqual({
      saveInDrafts: true,
      destination: null,
    });
  });

  it("stays in the chat when it was stopped and only the saved stop names its sandbox", async () => {
    seedsInChat(undefined, null);
    const stopStage = readStagedSandbox(pendingSendSurfaceKey(SEND_ID));
    if (stopStage === null) throw new Error("the stage is missing");
    usePendingSandboxSendStore.setState(({ sends }) => ({
      sends: {
        ...sends,
        [SEND_ID]: { ...sends[SEND_ID], stopRequested: true, stopStage },
      },
    }));
    useStagedSandboxStore.setState(useStagedSandboxStore.getInitialState());
    installHostDirectoryRows([TEAM]);
    await returnPendingSandboxMessage(SEND_ID, true, false);

    expect(waiting()).toBeUndefined();
    expect(
      Object.values(useUnsentMessageStore.getState().messages),
    ).toHaveLength(1);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("goes to Drafts when that was asked for before the owner changed", async () => {
    installHostDirectoryRows([TEAM]);
    waitsInChat({ saveInDrafts: true, destination: null }, null);

    await waitFor(() => expect(waiting()).toBeUndefined());
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(useUnsentMessageStore.getState().messages).toEqual({});
  });

  it("keeps waiting to go when the owner is the same", async () => {
    waitsInChat(undefined, null);
    act(() => {
      installHostDirectoryRows([PERSONAL]);
      answerHost(SANDBOX_HOST, CODEX_READY);
    });
    await act(() => vi.advanceTimersByTimeAsync(1_000));

    expect(waiting().content).toEqual(MESSAGE_CONTENT);
    expect(shown.lines).toEqual([]);
  });

  const OWN = {
    ...PERSONAL,
    owner: { kind: "user", id: "user-1" },
  } as const;
  it.each([TEAM, OWN])(
    "is compared with who it was chosen under when no owner can be read as it goes",
    async (row) => {
      const session = createMessageSessionHarness({
        ...CHAT,
        hostId: SANDBOX_HOST,
        userId: "user-1",
        settings: PICKED_SETTINGS,
      });
      sessionBridge.handle = session.handle;
      onTestFinished(() => {
        sessionBridge.handle = null;
        session.handle.dispose();
      });
      installHostDirectoryRows([UNREADABLE]);
      waitsInChat(undefined, null);
      session.openAsOwner();
      act(() => answerHost(SANDBOX_HOST, CODEX_READY));
      await waitFor(() => expect(session.sent).toHaveLength(1));
      const frame = session.sent[0];

      installHostDirectoryRows([row]);
      expect(hostDispatchIsCurrent(frame)).toBe(row === OWN);
    },
  );
});

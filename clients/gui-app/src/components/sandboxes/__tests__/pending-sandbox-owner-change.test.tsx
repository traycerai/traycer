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
import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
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
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

const shown = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("@/lib/reportable-error-toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/reportable-error-toast")>()),
  reportableWarningToast: (line: string) => void shown.lines.push(line),
}));

const PERSONAL = sandboxHostEntry(SANDBOX_HOST, null);
const TEAM = sandboxHostEntry(SANDBOX_HOST, { id: "team-1", name: "Team" });
const UNREADABLE = sandboxHostEntryWithoutOwner(SANDBOX_HOST);
const CHAT = { epicId: "epic-1", chatId: "existing-chat" };

const waiting = () => usePendingSandboxSendStore.getState().sends[SEND_ID];
const newChatDraft = () =>
  useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];

beforeEach(() => {
  shown.lines.length = 0;
  installHostDirectoryRows([PERSONAL]);
});
afterEach(() => resetHostDirectoryRows());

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

    await expect(waitForCreateChats(2)).rejects.toThrow();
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

  function waitsInChat(): void {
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
      send: { request: { kind: "message", chatId: CHAT.chatId } },
    });
    mocks.wake.mockResolvedValue({ kind: "awake" });
    answerSandboxRows([row], Date.now() + 60_000);
    mocks.listSandboxes.mockResolvedValue(listAnswers([row]));
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mountInChat();
  }

  it("goes back to the chat's box, and says why once", async () => {
    waitsInChat();
    act(() => {
      installHostDirectoryRows([TEAM]);
      answerHost(SANDBOX_HOST, CODEX_READY);
    });

    await waitFor(() =>
      expect(readComposerDraftSnapshot(CHAT).content).toEqual(MESSAGE_CONTENT),
    );
    await waitFor(() => expect(waiting()).toBeUndefined());
    expect(shown.lines).toEqual([HOST_OWNER_CHANGED_MESSAGE]);
  });

  it("keeps waiting to go when the owner is the same", async () => {
    waitsInChat();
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
      waitsInChat();
      session.openAsOwner();
      act(() => answerHost(SANDBOX_HOST, CODEX_READY));
      await waitFor(() => expect(session.sent).toHaveLength(1));
      const frame = session.sent[0];

      installHostDirectoryRows([row]);
      expect(hostDispatchIsCurrent(frame)).toBe(row === OWN);
    },
  );
});

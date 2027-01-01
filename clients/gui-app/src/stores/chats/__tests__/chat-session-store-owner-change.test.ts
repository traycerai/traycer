/**
 * A message its computer's transport still holds when that computer gets
 * another owner: the writer drops it and the person has it back.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  awaitHostHandoff,
  hostDispatchIsCurrent,
  hostWithdrawal,
  noteHostHandoff,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { readHostOwner, type HostOwnerRead } from "@/lib/host/host-owner";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
  sandboxHostEntryWithoutOwner,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS } from "@/stores/chats/queue-edit-custody";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
  type LegacyChatSessionHarness,
} from "./chat-session-test-support";
import { CONTENT, REACTION_CONTENT, SETTINGS } from "./reaction-store-harness";

const ADDRESS = {
  epicId: "task",
  chatId: "chat",
  hostId: "home",
  snapshotHostId: "home",
  userId: "owner",
};
const LINE = "This computer has a new owner, so your message wasn't sent.";
const PERSONAL = sandboxHostEntry(ADDRESS.hostId, null);
const TEAM = sandboxHostEntry(ADDRESS.hostId, { id: "team-1", name: "Team" });
const UNREADABLE = sandboxHostEntryWithoutOwner(ADDRESS.hostId);

const shown = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("@/lib/reportable-error-toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/reportable-error-toast")>()),
  reportableWarningToast: (line: string) => void shown.lines.push(line),
}));

const sandboxOwned = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/sandboxes/pending-sandbox-send", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/sandboxes/pending-sandbox-send")
  >()),
  pendingSandboxMessageOwnsAction: (id: string) => sandboxOwned.has(id),
}));

let chat: LegacyChatSessionHarness;
const state = () => chat.handle.store.getState();
const kept = () =>
  Object.values(useUnsentMessageStore.getState().messages).map(
    ({ content, settings, reason }) => ({ content, settings, reason }),
  );

beforeEach(() => {
  vi.useFakeTimers();
  shown.lines.length = 0;
  installFreshIndexedDb();
  installHostDirectoryRows([PERSONAL]);
  chat = createLegacyChatSessionHarness(ADDRESS);
  emitLegacySnapshot(chat.callbacks(), ADDRESS, {
    pendingFallback: undefined,
    pendingReturn: undefined,
  });
});

afterEach(() => {
  chat.handle.dispose();
  useWorktreeIntentStagingStore.getState().resetForTests();
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState());
  resetHostDirectoryRows();
  vi.useRealTimers();
});

const SENDER = { type: "user", userId: ADDRESS.userId } as const;

function sendTyped(spoken: boolean): void {
  state().sendMessage({
    content: sendable(CONTENT),
    sender: SENDER,
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content: CONTENT, browserAnnotations: [] },
    ...(spoken ? { spoken: true as const } : {}),
  });
}

function sendSeeded(hostOwner: HostOwnerRead | null | undefined): void {
  state().sendSeededUserMessage({
    messageId: "opening",
    clientActionId: "send-opening",
    content: sendable(CONTENT),
    sender: SENDER,
    settings: SETTINGS,
    worktreeIntent: FOLDER,
    hostOwner,
  });
}

/** The transport has the newest frame, and has not written it. */
function held(): ChatSubscribeClientFrame {
  const frame = chat.sent.at(-1);
  if (frame?.kind !== "send" && frame?.kind !== "editUserMessage")
    throw new Error("Expected a message");
  const withdrawal = hostWithdrawal(frame);
  if (withdrawal !== undefined) awaitHostHandoff(withdrawal);
  return frame;
}

/** The writer's turn for `frame`: whether it went out. */
function write(frame: ChatSubscribeClientFrame): boolean {
  if (hostWithdrawal(frame)?.aborted || !hostDispatchIsCurrent(frame))
    return false;
  const withdrawal = hostWithdrawal(frame);
  if (withdrawal !== undefined) noteHostHandoff(withdrawal);
  return true;
}

const STAGING_KEY = {
  surface: "owner",
  hostId: ADDRESS.hostId,
  epicId: ADDRESS.epicId,
  ownerKind: "chat",
  ownerId: ADDRESS.chatId,
} as const;
const FOLDER: WorktreeIntent = {
  entries: [
    {
      kind: "worktree",
      scripts: null,
      workspacePath: "/repo",
      repoIdentifier: null,
      isPrimary: true,
      branch: {
        type: "new",
        name: "picked",
        source: "main",
        carryUncommittedChanges: false,
      },
    },
  ],
};
const stagedFolder = () =>
  useWorktreeIntentStagingStore.getState().intentByKey[
    worktreeStagingKeyString(STAGING_KEY)
  ];

const settle = () => vi.advanceTimersByTimeAsync(0);

describe.each([
  { kind: "typed", send: () => sendTyped(false) },
  { kind: "opening", send: () => sendSeeded(undefined) },
])("a $kind message the writer still holds", ({ send }) => {
  it("is not written after the owner changes, and comes back once", async () => {
    useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, FOLDER);
    send();
    const frame = held();
    expect(frame).toMatchObject({ worktreeIntent: FOLDER });
    expect(stagedFolder()).toBeUndefined();
    installHostDirectoryRows([TEAM]);

    expect(write(frame)).toBe(false);
    await settle();

    expect(stagedFolder()).toEqual(FOLDER);
    expect(state().pendingActions).toEqual({});
    expect(state().pendingUserMessages).toEqual([]);
    const restored = state().failedSendRestoration;
    expect(restored?.content).toEqual(CONTENT);
    expect(restored?.reason).toContain(LINE);
    expect(kept()).toEqual([]);

    expect(write(frame)).toBe(false);
    await settle();
    expect(state().failedSendRestoration).toBe(restored);
    expect(chat.sent).toHaveLength(1);
  });

  it.each([
    { owner: "the same", row: PERSONAL },
    { owner: "not readable", row: UNREADABLE },
  ])("is written when the owner is $owner", async ({ row }) => {
    send();
    const frame = held();
    installHostDirectoryRows([row]);

    expect(write(frame)).toBe(true);
    await settle();
    expect(Object.keys(state().pendingActions)).toHaveLength(1);
    expect(state().failedSendRestoration).toBeNull();
  });

  it("is left alone when the owner changes after it was written", async () => {
    send();
    const frame = held();
    expect(write(frame)).toBe(true);
    installHostDirectoryRows([TEAM]);
    await settle();

    expect(Object.keys(state().pendingActions)).toHaveLength(1);
    expect(state().failedSendRestoration).toBeNull();
    expect(kept()).toEqual([]);
  });
});

describe("a message held back while its box can't take it", () => {
  const NOT_SENT = { content: CONTENT, settings: SETTINGS, reason: LINE };

  async function heldBack(sends: number): Promise<void> {
    const frames = Array.from({ length: sends }, () => {
      sendTyped(false);
      return held();
    });
    installHostDirectoryRows([TEAM]);
    expect(frames.map(write)).toEqual(frames.map(() => false));
    await settle();
  }

  it("stays in the chat as not sent when a newer draft has the box", async () => {
    await heldBack(1);
    const returned = state().failedSendRestoration;
    if (returned === null) throw new Error("Expected the message back");
    state().stateFailedSendRestoration(returned.clientActionId);

    expect(kept()).toEqual([NOT_SENT]);
    expect(state().failedSendRestoration).toBeNull();
    expect(state().errorNotices).toEqual([]);
    expect(state().lastCopyPrompts).toEqual({});
  });

  it("is in one place only once its box took it", async () => {
    await heldBack(1);
    const returned = state().failedSendRestoration;
    if (returned === null) throw new Error("Expected the message back");
    state().ackFailedSendRestoration(returned.clientActionId);
    chat.handle.dispose();
    expect(kept()).toEqual([]);
  });

  it("stays in the chat as not sent when another one is on its way to the box", async () => {
    await heldBack(2);
    expect(state().failedSendRestoration?.content).toEqual(CONTENT);
    expect(kept()).toEqual([NOT_SENT]);
    expect(state().pendingActions).toEqual({});
    expect(state().errorNotices).toEqual([]);
  });

  it("is left to the sandbox send that still holds it", async () => {
    sendTyped(false);
    const typed = held();
    sendSeeded(undefined);
    const opening = held();
    sandboxOwned.add("send-opening");
    onTestFinished(() => sandboxOwned.clear());
    installHostDirectoryRows([TEAM]);
    expect([typed, opening].map(write)).toEqual([false, false]);
    await settle();

    expect(kept()).toEqual([]);
    expect(Object.keys(state().lastCopyPrompts)).toEqual(["send-opening"]);
    state().ackFailedSendRestoration(
      state().failedSendRestoration?.clientActionId ?? "",
    );
    chat.handle.dispose();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("is left to that sandbox send too when it is the one on its way to the box", async () => {
    sendSeeded(undefined);
    const opening = held();
    sandboxOwned.add("send-opening");
    onTestFinished(() => sandboxOwned.clear());
    installHostDirectoryRows([TEAM]);
    expect(write(opening)).toBe(false);
    await settle();
    expect(state().failedSendRestoration?.clientActionId).toBe("send-opening");

    chat.handle.dispose();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(kept()).toEqual([]);
  });

  it("stays in the chat as not sent when the chat closes first", async () => {
    await heldBack(1);
    chat.handle.dispose();
    expect(kept()).toEqual([NOT_SENT]);
  });

  describe("and it was sent with folders of its own", () => {
    const pick = (folders: WorktreeIntent) =>
      useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, folders);

    beforeEach(async () => {
      pick(FOLDER);
      await heldBack(1);
      expect(stagedFolder()).toEqual(FOLDER);
    });

    it("keeps them when the chat closes, so the next message doesn't run in them", () => {
      chat.handle.dispose();
      expect(
        Object.values(useUnsentMessageStore.getState().messages),
      ).toMatchObject([{ worktreeIntent: FOLDER }]);
      expect(stagedFolder()).toBeUndefined();
    });

    it("leaves other folders staged when they were picked since", () => {
      const newer = {
        entries: [{ ...FOLDER.entries[0], workspacePath: "/newer" }],
      };
      pick(newer);
      chat.handle.dispose();
      expect(kept()).toEqual([NOT_SENT]);
      expect(stagedFolder()).toEqual(newer);
    });
  });
});

describe("an opening given back for its new owner before it was sent", () => {
  function giveBack(reason: string): void {
    state().returnSeededUserMessage({
      browserAnnotations: [],
      draftDeliveries: undefined,
      accountContext: undefined,
      messageId: "opening",
      clientActionId: "send-opening",
      content: CONTENT,
      sender: SENDER,
      settings: SETTINGS,
      reason,
    });
    expect(state().failedSendRestoration?.clientActionId).toBe("send-opening");
  }

  it.each([
    {
      how: "its box is taken",
      leave: () => state().stateFailedSendRestoration("send-opening"),
    },
    { how: "the chat closes first", leave: () => chat.handle.dispose() },
  ])("stays in the chat as not sent when $how", ({ leave }) => {
    giveBack(LINE);
    leave();
    expect(kept()).toEqual([
      { content: CONTENT, settings: SETTINGS, reason: LINE },
    ]);
  });

  it("is left as it was when it came back for another reason", () => {
    giveBack("a.csv isn't available.");
    state().stateFailedSendRestoration("send-opening");
    expect(kept()).toEqual([]);
  });
});

it.each([TEAM, PERSONAL])(
  "ends a reaction the writer still holds only for a new owner, and gives nothing back",
  async (row) => {
    state().sendMessage({
      content: sendable(REACTION_CONTENT),
      sender: SENDER,
      settings: SETTINGS,
      attachments: [],
      deliveryPolicy: "auto",
      restore: null,
    });
    const frame = held();
    installHostDirectoryRows([row]);
    expect(write(frame)).toBe(row === PERSONAL);
    await settle();

    expect(Object.keys(state().pendingActions)).toHaveLength(
      row === PERSONAL ? 1 : 0,
    );
    expect(state().failedSendRestoration).toBeNull();
    expect(kept()).toEqual([]);
    expect(shown.lines).toEqual([]);
  },
);

it("writes an opening message that was saved without an owner", () => {
  installHostDirectoryRows([TEAM]);
  sendSeeded(null);
  expect(write(held())).toBe(true);
});

it("does not hand an opening message to the transport when its owner had changed", () => {
  installHostDirectoryRows([TEAM]);
  sendSeeded({ kind: "user", id: "owner" });
  expect(chat.sent).toEqual([]);
});

/** The writer checked `frame`, and its bytes still wait in the relay. */
function pulled(frame: ChatSubscribeClientFrame): () => boolean {
  expect(hostDispatchIsCurrent(frame)).toBe(true);
  return () => !hostWithdrawal(frame)?.aborted;
}

describe("a saved edit the writer still holds", () => {
  function saveEdit(): void {
    state().editUserMessage({
      targetMessageId: "sent-before",
      content: sendable(CONTENT),
      keptAnnotationIds: null,
      sender: SENDER,
      settings: SETTINGS,
      revertFileChanges: false,
      revertArtifacts: false,
    });
  }

  it.each([
    { where: "before its check", passes: false },
    { where: "in the relay after it", passes: true },
  ])("does not go out when the owner changes $where", async ({ passes }) => {
    useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, FOLDER);
    saveEdit();
    const frame = held();
    const goesOut = passes ? pulled(frame) : () => write(frame);
    installHostDirectoryRows([TEAM]);
    expect(goesOut()).toBe(false);
    await settle();

    // With no answer pending the open edit takes changes, and Save, again.
    expect(state().pendingActions).toEqual({});
    expect(stagedFolder()).toEqual(FOLDER);
    expect(shown.lines).toEqual([LINE]);
  });

  it("goes out when the owner is the same", async () => {
    saveEdit();
    const frame = held();
    installHostDirectoryRows([PERSONAL]);
    expect(write(frame)).toBe(true);
    await settle();
    expect(Object.keys(state().pendingActions)).toHaveLength(1);
    expect(shown.lines).toEqual([]);
  });
});

describe("words said on a call that the writer still holds", () => {
  it.each([TEAM, PERSONAL])(
    "are taken back from the relay only for a new owner",
    async (row) => {
      sendTyped(true);
      const goesOut = pulled(held());
      installHostDirectoryRows([row]);
      await settle();
      expect(goesOut()).toBe(row === PERSONAL);
      expect(kept()).toHaveLength(row === PERSONAL ? 0 : 1);
    },
  );

  it.each([
    { where: "before they are said again", again: false },
    { where: "while they wait to go again", again: true },
  ])(
    "do not go again when the owner changes $where, and are not called unsent",
    async ({ again }) => {
      sendTyped(true);
      expect(write(held())).toBe(true);
      const reconnect = () => {
        chat.callbacks().onConnectionStatus("reconnecting", null, null, null);
        emitLegacySnapshot(chat.callbacks(), ADDRESS, {
          pendingFallback: undefined,
          pendingReturn: undefined,
        });
      };
      if (again) {
        reconnect();
        expect(chat.sent).toHaveLength(2);
        const goesOut = pulled(held());
        installHostDirectoryRows([TEAM]);
        expect(goesOut()).toBe(false);
      } else {
        installHostDirectoryRows([TEAM]);
        reconnect();
        expect(chat.sent).toHaveLength(1);
      }
      await settle();
      expect(state().pendingActions).toEqual({});
      expect(kept()).toEqual([
        { content: CONTENT, settings: SETTINGS, reason: null },
      ]);
    },
  );

  it("do not go again once the chat has settled them", async () => {
    sendTyped(true);
    expect(write(held())).toBe(true);
    chat.callbacks().onConnectionStatus("reconnecting", null, null, null);
    emitLegacySnapshot(chat.callbacks(), ADDRESS, {
      pendingFallback: undefined,
      pendingReturn: undefined,
    });
    expect(chat.sent).toHaveLength(2);
    const again = held();
    const [actionId] = Object.keys(state().pendingActions);
    chat.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: ADDRESS.epicId,
      chatId: ADDRESS.chatId,
      clientActionId: actionId,
      action: "send",
      status: "accepted",
      reason: null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    });
    expect(state().pendingActions).toEqual({});
    installHostDirectoryRows([TEAM]);

    expect(write(again)).toBe(false);
    await settle();
    expect(kept()).toEqual([]);
    expect(state().failedSendRestoration).toBeNull();
  });

  it("stay in the chat as not sent, with the reason", async () => {
    sendTyped(true);
    const frame = held();
    installHostDirectoryRows([TEAM]);

    expect(write(frame)).toBe(false);
    await settle();

    expect(state().pendingActions).toEqual({});
    expect(kept()).toEqual([
      { content: CONTENT, settings: SETTINGS, reason: LINE },
    ]);
  });

  it.each([TEAM, PERSONAL])(
    "said while away, are compared with who owned it then, when none could be read as they went",
    (row) => {
      chat.callbacks().onConnectionStatus("reconnecting", null, null, null);
      state().keepSpokenMessage(
        {
          content: sendable(CONTENT),
          sender: SENDER,
          settings: SETTINGS,
          attachments: [],
          deliveryPolicy: "auto",
          restore: null,
          spoken: true,
        },
        "resume",
      );
      expect(chat.sent).toEqual([]);
      installHostDirectoryRows([UNREADABLE]);
      emitLegacySnapshot(chat.callbacks(), ADDRESS, {
        pendingFallback: undefined,
        pendingReturn: undefined,
      });
      const frame = held();
      installHostDirectoryRows([row]);
      expect(write(frame)).toBe(row === PERSONAL);
    },
  );

  it("go out when the owner is the same", async () => {
    sendTyped(true);
    const frame = held();
    installHostDirectoryRows([PERSONAL]);

    expect(write(frame)).toBe(true);
    await settle();
    expect(kept()).toEqual([]);
  });
});

describe("a message sent again, whose first copy may have arrived", () => {
  async function retried(
    pressedBy: HostOwnerRead | null | undefined,
  ): Promise<ChatSubscribeClientFrame> {
    sendTyped(false);
    const first = held();
    expect(write(first)).toBe(true);
    await vi.advanceTimersByTimeAsync(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);
    if (first.kind !== "send") throw new Error("Expected a message");
    const retrying = state().recoverUnsentMessage(first.messageId, {
      kind: "retry",
      prepare: (dispatch, { settings }) =>
        dispatch(sendable(CONTENT), settings, pressedBy),
    });
    expect(await retrying).toBe(true);
    return held();
  }

  it("is not written after the owner changes, and does not claim it never arrived", async () => {
    const again = await retried(undefined);
    installHostDirectoryRows([TEAM]);

    expect(write(again)).toBe(false);
    await vi.advanceTimersByTimeAsync(0);

    expect(state().pendingActions).toEqual({});
    expect(kept()).toEqual([
      { content: CONTENT, settings: SETTINGS, reason: null },
    ]);
    expect(state().failedSendRestoration).toBeNull();
  });

  it.each([TEAM, PERSONAL])(
    "is compared with the owner of the press when none could be read as it went",
    async (row) => {
      const pressedBy = readHostOwner(ADDRESS.hostId);
      if (pressedBy === null) throw new Error("Expected an owner");
      installHostDirectoryRows([UNREADABLE]);
      const again = await retried(pressedBy);
      installHostDirectoryRows([row]);
      expect(write(again)).toBe(row === PERSONAL);
    },
  );

  it("is written when no owner could be read at the press", async () => {
    const again = await retried(null);
    installHostDirectoryRows([TEAM]);
    expect(write(again)).toBe(true);
  });

  it("is written when the owner is the same", async () => {
    const again = await retried(undefined);
    installHostDirectoryRows([PERSONAL]);

    expect(write(again)).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(Object.keys(state().pendingActions)).toHaveLength(1);
  });
});

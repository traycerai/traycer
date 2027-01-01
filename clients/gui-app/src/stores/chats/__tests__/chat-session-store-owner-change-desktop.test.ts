/**
 * A desktop message held back for its computer's new owner, whose draft the
 * desktop's main process answers for.
 */
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import {
  awaitHostHandoff,
  hostDispatchIsCurrent,
  hostWithdrawal,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { LandingSendsResponse } from "@traycer-clients/shared/landing-send-operations";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  installDesktopLandingSends,
  type LandingSendsBridge,
} from "@/lib/persist/landing-sends-port";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import {
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
  type LegacyChatSessionHarness,
} from "./chat-session-test-support";
import { CONTENT, SETTINGS } from "./reaction-store-harness";

const ADDRESS = {
  epicId: "task",
  chatId: "chat",
  hostId: "home",
  snapshotHostId: "home",
  userId: "owner",
};
const LINE = "This computer has a new owner, so your message wasn't sent.";
const RETURNED_TO = {
  address: { kind: "chat-composer", key: "another-slot" },
  draftId: "draft-1",
} as const;

type Returned = Extract<
  LandingSendsResponse,
  { kind: "chat-draft-send-settled" }
>["returned"];

const shown = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("@/lib/reportable-error-toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/reportable-error-toast")>()),
  reportableWarningToast: (line: string) => void shown.lines.push(line),
}));

const saving = vi.hoisted(() => ({ refused: false }));
vi.mock("@/stores/chats/unsent-message-store", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/chats/unsent-message-store")
    >();
  return {
    ...actual,
    keepUnsentMessage: (
      message: Parameters<typeof actual.keepUnsentMessage>[0],
    ) => {
      if (!saving.refused) return actual.keepUnsentMessage(message);
      // As a refused write leaves it: this window alone holds the row.
      const { messageId } = message;
      actual.useUnsentMessageStore.setState({
        messages: { [messageId]: message },
        unsavedIds: new Set([messageId]),
      });
      return false;
    },
  };
});

const main = { returned: "slot" as Returned, asked: [] as string[] };
let chat: LegacyChatSessionHarness;
const state = () => chat.handle.store.getState();
const kept = () => Object.values(useUnsentMessageStore.getState().messages);

function answer(
  request: Parameters<LandingSendsBridge["call"]>[0],
): LandingSendsResponse {
  main.asked.push(request.kind);
  const to = main.returned === "slot" ? { returnedTo: RETURNED_TO } : {};
  switch (request.kind) {
    case "track-chat-draft-send":
      return { kind: "chat-draft-send-tracked" };
    case "refuse-chat-draft-send":
      return {
        kind: "chat-draft-send-settled",
        returned: main.returned,
        ...to,
      };
    default:
      return { kind: "unavailable", reason: "not part of this test" };
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  shown.lines.length = 0;
  main.asked.length = 0;
  saving.refused = false;
  installFreshIndexedDb();
  installHostDirectoryRows([sandboxHostEntry(ADDRESS.hostId, null)]);
  installDesktopLandingSends({
    call: answer,
    onChange: () => ({ dispose: () => undefined }),
    onRetirementsChange: () => ({ dispose: () => undefined }),
  });
  chat = createLegacyChatSessionHarness(ADDRESS);
  emitLegacySnapshot(chat.callbacks(), ADDRESS, {
    pendingFallback: undefined,
    pendingReturn: undefined,
  });
});

afterEach(() => {
  chat.handle.dispose();
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState());
  resetHostDirectoryRows();
  vi.useRealTimers();
});

async function heldBack(returned: Returned, refused: boolean): Promise<void> {
  main.returned = returned;
  saving.refused = refused;
  state().sendMessage({
    content: sendable(CONTENT),
    sender: { type: "user", userId: ADDRESS.userId },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content: CONTENT, browserAnnotations: [], draftDeliveries: [] },
  });
  const frame = chat.sent.at(-1);
  if (frame?.kind !== "send") throw new Error("Expected a message");
  const withdrawal = hostWithdrawal(frame);
  if (withdrawal !== undefined) awaitHostHandoff(withdrawal);
  installHostDirectoryRows([
    sandboxHostEntry(ADDRESS.hostId, { id: "team-1", name: "Team" }),
  ]);
  expect(hostDispatchIsCurrent(frame)).toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(main.asked).toContain("refuse-chat-draft-send");
}

function returnedId(): string {
  const actionId = state().failedSendRestoration?.clientActionId;
  if (actionId === undefined) throw new Error("Expected the message back");
  return actionId;
}

const LEFT = [
  { how: "its chat closes", leave: () => chat.handle.dispose() },
  {
    how: "its chat can't show that box",
    leave: (actionId: string) => state().stateFailedSendRestoration(actionId),
  },
];

it.each(LEFT)(
  "is in one place only when the desktop put it back in its box and $how",
  async ({ leave }) => {
    await heldBack("slot", false);
    leave(returnedId());
    await vi.advanceTimersByTimeAsync(1_000);

    expect(kept()).toEqual([]);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(state().lastCopyPrompts).toEqual({});
    expect(shown.lines).toEqual([LINE]);
  },
);

it("says nothing when its chat closes while the desktop still holds it", async () => {
  await heldBack("held", false);
  chat.handle.dispose();
  await vi.advanceTimersByTimeAsync(1_000);

  expect(kept()).toEqual([]);
  expect(shown.lines).toEqual([]);
});

it("stays in the chat as not sent at once when a newer draft has its desktop box", async () => {
  await heldBack("displaced", false);
  await vi.advanceTimersByTimeAsync(1_000);

  expect(kept()).toMatchObject([{ content: CONTENT, reason: LINE }]);
  expect(state().failedSendRestoration).toBeNull();
  expect(useLandingDraftStore.getState().drafts).toEqual([]);
  expect(main.asked).toContain("finish-displaced-draft-return");
});

it("takes its folders off the next message when the chat can't save one and closes", async () => {
  const key: WorktreeStagingKey = {
    surface: "owner",
    hostId: ADDRESS.hostId,
    epicId: ADDRESS.epicId,
    ownerKind: "chat",
    ownerId: ADDRESS.chatId,
  };
  const { setIntent, resetForTests } = useWorktreeIntentStagingStore.getState();
  onTestFinished(resetForTests);
  setIntent(key, {
    entries: [
      {
        kind: "local",
        workspacePath: "/repo",
        repoIdentifier: null,
        isPrimary: true,
      },
    ],
  });
  await heldBack("displaced", true);
  chat.handle.dispose();
  expect(readStagedWorktreeIntent(key)).toBeNull();
});

it.each(LEFT)(
  "leaves the desktop its copy when the chat can't save one and $how",
  async ({ leave }) => {
    await heldBack("displaced", true);
    leave(returnedId());
    await vi.advanceTimersByTimeAsync(1_000);

    expect(kept()).toEqual([]);
    expect(main.asked).not.toContain("finish-displaced-draft-return");
    const { failedSendRestoration, lastCopyPrompts } = state();
    expect(
      failedSendRestoration ?? Object.values(lastCopyPrompts).at(0),
    ).toMatchObject({ content: CONTENT, mainDisplaced: true });
  },
);

/**
 * A snapshot diff of a chat set aside acquires no chat session, the live
 * stream its file contents come from, whether the reason is there when it
 * opens or arrives while it is open. Any other reason keeps the session.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SnapshotDiffTileBody } from "@/components/epic-canvas/renderers/snapshot-diff-tile-body";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  makeSnapshotCumulativeDiffTile,
  withSnapshotDiffChatHost,
} from "@/lib/chat/snapshot-diff-tile";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { SnapshotDiffTileRef } from "@/stores/epics/canvas/types";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

/** Whether each render asked for the chat's session. */
const session = vi.hoisted(() => ({ asked: [] as boolean[] }));

vi.mock("@/lib/registries/chat-session-registry", async (importActual) => ({
  ...(await importActual<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useChatSessionHandle: (
    _chatId: string,
    _hostId: string,
    enabled: boolean,
  ) => {
    session.asked.push(enabled);
    return null;
  },
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

const EPIC_ID = "epic-diff";
const CHAT_ID = "chat-1";
const HOST = "host-1";
const OWNER = "owner-1";
const NAMED = [{ ownerUserId: OWNER, chatId: CHAT_ID }];
const NAMED_UNCHECKED = [
  { ownerUserId: OWNER, chatId: CHAT_ID, reason: "no-evidence" as const },
];
// The task's row for chat-1 states no kind and has no parent: a bot.
const SET_ASIDE_NOTICE =
  "This bot couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.";
// Any kind's set-aside sentence, for the checks that it is absent.
const ANY_SET_ASIDE_NOTICE =
  /^This (agent|bot|thread) couldn't be updated to the new version\./;

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

function liveHandle() {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("expected the task's session");
  return handle;
}

function setResult(result: Partial<ChatMigrationResult>): void {
  act(() => {
    liveHandle().store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: { ...DONE, ...result },
        lastFinished: null,
      },
    });
  });
}

/** A diff of the chat that reads it on `hostId`. */
function diffReadOn(hostId: string): SnapshotDiffTileRef {
  return makeSnapshotCumulativeDiffTile({
    hostId,
    chatId: CHAT_ID,
    filePath: "src/a.ts",
  });
}

function openDiff(node: SnapshotDiffTileRef): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext value={liveHandle()}>
        <TabHostProvider hostId={node.hostId}>
          <TileFindScope
            node={node}
            viewTabId="view-1"
            tileId={node.id}
            epicId={EPIC_ID}
            isActive
          >
            <SnapshotDiffTileBody node={node} viewTabId="view-1" />
          </TileFindScope>
        </TabHostProvider>
      </EpicSessionContext>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  session.asked = [];
  warmEpic(EPIC_ID, [chatProjection(CHAT_ID, { hostId: HOST, userId: OWNER })]);
  handleHostIds.set(liveHandle(), HOST);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("a snapshot diff of a chat with a reason", () => {
  it("acquires no session for a chat set aside, and shows its card", () => {
    setResult({ setAsideChatIds: NAMED });

    openDiff(diffReadOn(HOST));

    expect(screen.getByText(SET_ASIDE_NOTICE)).not.toBeNull();
    expect(session.asked.length).toBeGreaterThan(0);
    expect(session.asked).not.toContain(true);
  });

  it("gives up the session it holds when the chat is set aside", () => {
    openDiff(diffReadOn(HOST));
    expect(session.asked.at(-1)).toBe(true);

    setResult({ setAsideChatIds: NAMED });

    expect(session.asked.at(-1)).toBe(false);
    expect(screen.getByText(SET_ASIDE_NOTICE)).not.toBeNull();
  });

  it("of a published copy the pool serves gives up its session when the chat is set aside on its own host", () => {
    openDiff(withSnapshotDiffChatHost(diffReadOn(POOL_HOST_ID), HOST));
    expect(session.asked.at(-1)).toBe(true);

    setResult({ setAsideChatIds: NAMED });

    expect(session.asked.at(-1)).toBe(false);
    expect(screen.getByText(SET_ASIDE_NOTICE)).not.toBeNull();
  });

  it.each([
    ["being updated", { kindlessAreUpdating: true }],
    ["not checked", { uncheckedChatIds: NAMED_UNCHECKED }],
  ] as const)("keeps the session of a chat %s", (_name, result) => {
    setResult(result);

    openDiff(diffReadOn(HOST));

    expect(session.asked.at(-1)).toBe(true);
    expect(screen.queryByText(ANY_SET_ASIDE_NOTICE)).toBeNull();
  });
});

describe("a snapshot diff's set-aside card names the chat by its kind", () => {
  beforeEach(() => {
    session.asked = [];
  });
  afterEach(() => {
    cleanup();
    coolAllEpics();
  });

  it.each([
    ["a thread", { chatKind: "thread" }, "thread"],
    ["a worker", { parentId: "parent-chat" }, "worker"],
  ] as const)("says %s's notice as its own kind", (_label, overrides, noun) => {
    // The suite's own task is replaced by one that holds this chat's kind.
    coolAllEpics();
    warmEpic(EPIC_ID, [
      chatProjection(CHAT_ID, { hostId: HOST, userId: OWNER, ...overrides }),
      chatProjection("parent-chat", { hostId: HOST, userId: OWNER }),
    ]);
    handleHostIds.set(liveHandle(), HOST);
    setResult({ setAsideChatIds: NAMED });

    openDiff(diffReadOn(HOST));

    expect(
      screen.getByText(
        `This ${noun} couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.`,
      ),
    ).not.toBeNull();
  });
});

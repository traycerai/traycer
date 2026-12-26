/**
 * The published copy of a chat set aside on the status lane's host reads
 * nothing: no cloud read and no replica read, whether the reason is there when
 * it opens or arrives on an open copy. Every other reason, and a reader bound
 * to another host, keeps the copy's normal route.
 */
import { act, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  installPublishedChatTileHooks,
  mockUseChatReplicaRead,
  mockUseCloudChatTranscript,
  NODE,
  refusedUnpublished,
  render,
  replicaOk,
} from "./published-chat-tile-test-support";
import { PublishedChatTile } from "@/components/epic-canvas/renderers/published-chat-tile";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

installPublishedChatTileHooks(undefined);
afterEach(coolAllEpics);

// The task holds no row for the copy's chat here, so it is named as an agent.
const SET_ASIDE_NOTICE =
  "This agent couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.";
const ANY_SET_ASIDE_NOTICE =
  /^This (agent|bot|thread) couldn't be updated to the new version\./;
const NAMED = [{ ownerUserId: NODE.ownerUserId, chatId: NODE.chatId }];
const NAMED_UNCHECKED = [
  {
    ownerUserId: NODE.ownerUserId,
    chatId: NODE.chatId,
    reason: "no-evidence" as const,
  },
];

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

/** The task's session, its status lane bound to `laneHostId`. */
function sessionOn(laneHostId: string): OpenEpicStoreHandle {
  return sessionHolding(laneHostId, []);
}

/** {@link sessionOn} for a task whose chat rows are `chats`. */
function sessionHolding(
  laneHostId: string,
  chats: ReadonlyArray<ChatProjection>,
): OpenEpicStoreHandle {
  warmEpic(NODE.taskId, chats);
  const handle = __getOpenEpicRegistryForTests().peek(NODE.taskId);
  if (handle === null) throw new Error("expected the task's session");
  handleHostIds.set(handle, laneHostId);
  return handle;
}

function setResult(
  handle: OpenEpicStoreHandle,
  result: Partial<ChatMigrationResult>,
): void {
  act(() => {
    handle.store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: { ...DONE, ...result },
        lastFinished: null,
      },
    });
  });
}

function openCopy(handle: OpenEpicStoreHandle): void {
  render(
    <EpicSessionContext value={handle}>
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId={NODE.taskId}
      />
    </EpicSessionContext>,
  );
}

function reads(): { readonly cloud: number; readonly replica: number } {
  return {
    cloud: mockUseCloudChatTranscript.mock.calls.length,
    replica: mockUseChatReplicaRead.mock.calls.length,
  };
}

function copyHasNothingPublished(): void {
  mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
  mockUseChatReplicaRead.mockReturnValue(replicaOk(NODE));
}

describe("the published copy of a chat set aside", () => {
  it("reads neither the cloud nor the replica, and shows the card with no transcript", () => {
    copyHasNothingPublished();
    const handle = sessionOn(NODE.ownerHostId);
    setResult(handle, { setAsideChatIds: NAMED });

    openCopy(handle);

    expect(screen.getByText(SET_ASIDE_NOTICE)).not.toBeNull();
    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();
    expect(reads()).toEqual({ cloud: 0, replica: 0 });
  });

  it("releases an open copy's readers when the reason arrives", () => {
    copyHasNothingPublished();
    const handle = sessionOn(NODE.ownerHostId);
    openCopy(handle);
    expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();

    setResult(handle, { setAsideChatIds: NAMED });
    const afterCard = reads();
    setResult(handle, { setAsideChatIds: NAMED, runId: 2 });

    expect(screen.getByText(SET_ASIDE_NOTICE)).not.toBeNull();
    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();
    expect(reads()).toEqual(afterCard);
  });

  it.each([
    ["being updated", { kindlessAreUpdating: true }, NODE.ownerHostId] as const,
    [
      "not checked",
      { uncheckedChatIds: NAMED_UNCHECKED },
      NODE.ownerHostId,
    ] as const,
    [
      "set aside, read through a session bound to another host",
      { setAsideChatIds: NAMED },
      "another-host",
    ] as const,
  ])(
    "keeps the normal route for a copy of a chat %s",
    (_name, result, laneHostId) => {
      copyHasNothingPublished();
      const handle = sessionOn(laneHostId);
      setResult(handle, result);

      openCopy(handle);

      expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();
      expect(screen.queryByText(ANY_SET_ASIDE_NOTICE)).toBeNull();
      expect(reads().cloud).toBeGreaterThan(0);
    },
  );
});

describe("the set-aside card of a published copy names the chat by its kind", () => {
  it.each([
    ["a bot", {}, "bot"],
    ["a thread", { chatKind: "thread" }, "thread"],
    ["a worker", { parentId: "parent-chat" }, "worker"],
  ] as const)("says %s as %s", (_label, overrides, noun) => {
    copyHasNothingPublished();
    const handle = sessionHolding(NODE.ownerHostId, [
      chatProjection(NODE.chatId, overrides),
      chatProjection("parent-chat", {}),
    ]);
    setResult(handle, { setAsideChatIds: NAMED });

    openCopy(handle);

    expect(
      screen.getByText(
        `This ${noun} couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.`,
      ),
    ).not.toBeNull();
  });
});

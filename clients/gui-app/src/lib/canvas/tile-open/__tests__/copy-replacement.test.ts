/**
 * The canvas store puts a live chat in its published copy's tab only for a
 * replacement the chat placement issued, of the very copy it saw.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CopyReplacement } from "../chat-placement";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import { putChatInItsCopysTab } from "../chat-open-gate";

const TASK_ID = "task-copy-replacement";

const COPY = makePublishedChatTileRef({
  taskId: TASK_ID,
  chatId: "chat-shared",
  ownerUserId: "owner-a",
  ownerHostId: "chat-host",
  name: "Published",
  hostId: "session-host",
});
const LIVE: EpicArtifactRef = {
  id: "chat-shared",
  instanceId: "inst-live",
  type: "chat",
  name: "Live",
  hostId: "chat-host",
  ownerUserId: "owner-a",
};

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

function tilesOf(tabId: string) {
  return useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId;
}

/** A task tab holding the copy, and the replacement an open of the chat gets. */
function replacementOfOpenCopy(): {
  readonly tabId: string;
  readonly paneId: string;
  readonly replacement: CopyReplacement;
} {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(TASK_ID, "Task");
  store.openTileInTab(tabId, COPY);
  const root = useEpicCanvasStore.getState().canvasByTabId[tabId]?.root;
  if (root === null || root === undefined) throw new Error("expected a pane");
  const paneId = collectPanes(root)[0].id;
  const made: CopyReplacement[] = [];
  const replace = store.replacePublishedChatTileInTab;
  useEpicCanvasStore.setState({
    replacePublishedChatTileInTab: (_tabId, _paneId, replacement) => {
      made.push(replacement);
    },
  });
  putChatInItsCopysTab({
    tabId,
    copyInstanceId: COPY.instanceId,
    chatOwnerUserId: "owner-a",
    chat: LIVE,
  });
  useEpicCanvasStore.setState({ replacePublishedChatTileInTab: replace });
  const [replacement] = made;
  return { tabId, paneId, replacement };
}

function replace(
  target: { readonly tabId: string; readonly paneId: string },
  replacement: CopyReplacement,
): void {
  useEpicCanvasStore
    .getState()
    .replacePublishedChatTileInTab(target.tabId, target.paneId, replacement);
}

describe("replacing a published copy's tab with its live chat", () => {
  it("puts the chat in the copy's place for an issued replacement", () => {
    const target = replacementOfOpenCopy();

    replace(target, target.replacement);

    expect(Object.values(tilesOf(target.tabId) ?? {})).toEqual([
      { ...LIVE, instanceId: target.replacement.chat.instanceId },
    ]);
  });

  it.each([
    { what: "a copy of it", changed: {} },
    {
      what: "a copy of it with another chat",
      changed: { chat: { ...LIVE, ownerUserId: "owner-b" } },
    },
  ])("changes nothing for $what", ({ changed }) => {
    const target = replacementOfOpenCopy();
    const before = tilesOf(target.tabId);

    replace(target, { ...target.replacement, ...changed });

    expect(tilesOf(target.tabId)).toBe(before);
  });

  it("cannot be changed once issued", () => {
    const { replacement } = replacementOfOpenCopy();

    expect(() => Object.assign(replacement, { chat: COPY })).toThrow(TypeError);
    expect(() =>
      Object.assign(replacement.chat, { ownerUserId: "owner-b" }),
    ).toThrow(TypeError);
  });

  it("changes nothing where the tab's tile changed since the placement saw it", () => {
    const target = replacementOfOpenCopy();
    useEpicCanvasStore
      .getState()
      .renameArtifactInTab(target.tabId, COPY.id, "Renamed", COPY.hostId);
    const before = tilesOf(target.tabId);
    expect(before?.[COPY.instanceId]?.name).toBe("Renamed");

    replace(target, target.replacement);

    expect(tilesOf(target.tabId)).toBe(before);
  });
});

describe("putting a chat in its copy's tab", () => {
  it.each([
    {
      chatOf: "another owner",
      chatOwnerUserId: "owner-b",
      // As a row's live tile can, it names no owner itself.
      chat: { ...LIVE, ownerUserId: undefined },
    },
    {
      chatOf: "another computer",
      chatOwnerUserId: "owner-a",
      chat: { ...LIVE, hostId: "other-host" },
    },
  ])(
    "changes nothing for a chat of $chatOf under the copy's id",
    ({ chatOwnerUserId, chat }) => {
      const store = useEpicCanvasStore.getState();
      const tabId = store.openEpicTab(TASK_ID, "Task");
      store.openTileInTab(tabId, COPY);
      const before = tilesOf(tabId);

      putChatInItsCopysTab({
        tabId,
        copyInstanceId: COPY.instanceId,
        chatOwnerUserId,
        chat,
      });

      expect(tilesOf(tabId)).toBe(before);
    },
  );
});

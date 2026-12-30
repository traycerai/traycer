import {
  installDesktopFixture,
  flushDesktop,
  trackedDrafts,
  putText,
} from "./chat-tile-reconnect-send-desktop-controls";
import { afterEach, expect, it, vi } from "vitest";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { replaceMovedChatTabsInEpic } from "@/lib/chats/chat-tab-ownership";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import {
  composerDraftRememberSynced,
  readComposerDraftSnapshot,
} from "@/stores/composer/composer-draft-store";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ARTIFACT,
  EPIC_ID,
  FIRST_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  clickSend,
  mountListedTile,
  mountOnItsHost,
  openStream,
  openStreamInTurn,
  CHAT_ADDRESS,
  sendFramesOf,
  sessionPeers,
  textInContent,
  streams,
} from "./chat-tile-evicted-send-support";
import {
  HOST_ID,
  MOCK_HOST_DIRECTORY,
} from "./chat-tile-evicted-send-mock-state";
import { composerBoundHostId } from "@/lib/drafts/draft-mirror-coordinator";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { useActiveTileRef } from "@/stores/epics/canvas/canvas-selectors";
import { useChatComposerDraft } from "@/components/chat/composer/use-chat-composer-draft";
import { chatMention } from "@/components/chat/composer/__tests__/chat-mention-fixture";
import { requestComposerMention } from "@/lib/composer/composer-mention-request";

installDesktopFixture();
const oldHost = "old-computer";
afterEach(() => {
  vi.restoreAllMocks();
  useEpicCanvasStore.getState().closeTabsForEpics([EPIC_ID]);
});

function ActiveChat({ tabId }: { tabId: string }) {
  const node = useActiveTileRef(tabId);
  const paneId = useEpicCanvasStore(
    (state) => state.canvasByTabId[tabId]?.activePaneId,
  );
  if (node?.type !== "chat" || !paneId) return null;
  return (
    <TabHostProvider key={node.instanceId} hostId={node.hostId}>
      <ChatTile node={node} viewTabId={tabId} tileId={paneId} isActive />
    </TabHostProvider>
  );
}

async function typeAndErase(hostId: string) {
  const editor = screen.getByTestId("composer-editor");
  expect(composerBoundHostId(CHAT_ADDRESS)).toBe(hostId);
  expect(editorOf(editor).getText()).toBe("");
  for (const key of "test") typeInto(editor, key);
  for (let i = 0; i < 4; i++)
    act(() => {
      const { state, view } = editorOf(editor);
      if (
        !view.someProp("handleKeyDown", (f) =>
          f(view, new KeyboardEvent("keydown", { key: "Backspace" })),
        )
      )
        view.dispatch(
          state.tr.delete(state.selection.from - 1, state.selection.from),
        );
    });
  expect(editorOf(editor).getText()).toBe("");
  await flushDesktop();
  return rememberDraftOn(hostId);
}

async function rememberDraftOn(hostId: string) {
  const row = readComposerDraftSnapshot(CHAT_ADDRESS);
  if (!row.draftId) throw new Error("Missing draft");
  const id = row.draftId;
  act(() =>
    composerDraftRememberSynced(id, 1, row.generation, {
      ownerHostId: hostId,
    }),
  );
  await flushDesktop();
  expect(readComposerDraftSnapshot(CHAT_ADDRESS).ownerHostId).toBe(hostId);
  return id;
}
function typeInto(input: HTMLElement, text: string) {
  const { view } = editorOf(input);
  act(() => {
    const { from, to } = view.state.selection;
    const insert = () => view.state.tr.insertText(text);
    if (
      !view.someProp("handleTextInput", (handler) =>
        handler(view, from, to, text, insert),
      )
    )
      view.dispatch(insert());
  });
}
it("sends from the replaced tab after typing and erasing on both computers", async () => {
  const { ownerUserId } = TEAM_CREATOR_CHAT_SOURCE;
  const find = MOCK_HOST_DIRECTORY.findById;
  const entry = find(HOST_ID);
  if (!entry) throw new Error("Missing test computer");
  vi.spyOn(MOCK_HOST_DIRECTORY, "findById").mockImplementation((id) =>
    id === oldHost ? { ...entry, hostId: id } : find(id),
  );
  vi.spyOn(MOCK_HOST_DIRECTORY, "knownHostIds").mockReturnValue([
    oldHost,
    HOST_ID,
    "pool",
  ]);
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openEpicTab(EPIC_ID, "Task");
  canvas.openTileInTab(tabId, {
    ...CHAT_ARTIFACT,
    hostId: oldHost,
    ownerUserId,
  });
  mountListedTile({
    source: TEAM_CREATOR_CHAT_SOURCE,
    tabHostId: oldHost,
    evicted: false,
    tagged: true,
    frameTile: () => <ActiveChat tabId={tabId} />,
    ownComputer: oldHost,
  });
  await waitFor(() => expect(streams).toHaveLength(1));
  openStreamInTurn(streams[0], ADMITTED_SAVED_CREATOR_ACCESS, {
    hostId: oldHost,
    managedCommands: undefined,
    ownerUserId,
    turn: "settled",
  });
  await screen.findByText("An earlier message");
  expect(sessionPeers()).toEqual([oldHost]);
  const previous = await typeAndErase(oldHost);
  act(() =>
    expect(
      replaceMovedChatTabsInEpic({
        ...CHAT_ADDRESS,
        sourceHostId: oldHost,
        ownerHostId: HOST_ID,
        ownerUserId,
        name: undefined,
      }),
    ).toBe(true),
  );
  await waitFor(() => expect(streams).toHaveLength(2));
  openStream(streams[1], ADMITTED_SAVED_CREATOR_ACCESS, undefined, ownerUserId);
  await screen.findByText("An earlier message");
  const task = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (!task) throw new Error("No task");
  expect(getEpicSessionHandleHostId(task)).toBe(oldHost);
  const state = task.store.getState();
  act(() => state.applyChatRecords([], state.peekChatIngestSeq()));
  await waitFor(() =>
    expect(task.store.getState().chats.byId[CHAT_ARTIFACT.id]).toBeUndefined(),
  );
  const current = await typeAndErase(HOST_ID);
  expect(current).not.toBe(previous);
  typeInto(screen.getByTestId("composer-editor"), FIRST_TEXT);
  await flushDesktop();
  await expectOneSend(1, current);
  expect(textInContent(sendFramesOf(streams[1])[0].content)).toBe(FIRST_TEXT);
});

async function expectOneSend(index: number, current: string) {
  clickSend();
  await waitFor(
    () =>
      expect(
        sendFramesOf(streams[index]).length ||
          screen.queryByText("Not sent. Try again."),
      ).toBeTruthy(),
    { timeout: 3500 },
  );
  expect(
    trackedDrafts().map((row) => row.send.drafts[0]?.source?.draftId),
  ).toEqual([current]);
  expect(sendFramesOf(streams[index])).toHaveLength(1);
}

it.each(["sibling closed", "mention queued"])(
  "sends the fork of a foreign draft once (%s)",
  async (scenario) => {
    putText(FIRST_TEXT);
    await flushDesktop();
    const original = await rememberDraftOn(oldHost);
    if (scenario === "mention queued") {
      const mention = chatMention("worker-1");
      if (mention.contextType !== "chat")
        throw new Error("Expected a chat mention");
      requestComposerMention(CHAT_ADDRESS, { ...mention, epicId: EPIC_ID });
    }
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const editor = screen.getByTestId("composer-editor");
    if (scenario === "sibling closed") {
      expect(composerBoundHostId(CHAT_ADDRESS)).toBe(HOST_ID);
      const sibling = renderHook(() =>
        useChatComposerDraft({
          address: CHAT_ADDRESS,
          hostId: HOST_ID,
          followsStoredDraft: true,
          editorReadyTick: 0,
          editorRef: { current: null },
          chatTitle: null,
          epicTitle: null,
        }),
      );
      sibling.unmount();
      expect(composerBoundHostId(CHAT_ADDRESS)).toBeNull();
      typeInto(editor, "!");
    } else {
      await waitFor(() =>
        expect(JSON.stringify(editorOf(editor).getJSON())).toContain(
          "worker-1",
        ),
      );
    }
    await flushDesktop();
    const fork = readComposerDraftSnapshot(CHAT_ADDRESS);
    expect(fork.supersedes).toBe(original);
    if (!fork.draftId) throw new Error("Expected a fork");
    await expectOneSend(0, fork.draftId);
    const sent = sendFramesOf(streams[0])[0].content;
    expect(textInContent(sent)).toContain(FIRST_TEXT);
    if (scenario === "mention queued")
      expect(JSON.stringify(sent)).toContain("worker-1");
    else expect(textInContent(sent)).toContain("!");
  },
);

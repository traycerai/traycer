import { cleanup } from "@testing-library/react";
import { afterEach, assert, describe, expect, it } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  updateWarmEpicChat,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { QuoteSelectionSnapshot } from "../use-quote-selection";
import { workerQuoteDestination } from "../worker-quote";

const EPIC_ID = "epic-worker-quote";
const HOST = "host-1";
const BOT = { epicId: EPIC_ID, chatId: "bot-release" };
const OTHER_BOT = { epicId: EPIC_ID, chatId: "bot-build" };
const WORKER_ID = "worker-1";

const bot = (id: string, title: string, createdAt: number) =>
  chatProjection(id, {
    title,
    createdAt,
    chatKind: "bot",
    userId: "owner-1",
    hostId: HOST,
  });
const OWNER = bot(BOT.chatId, "Release helper", 1);

function warm() {
  warmEpic(EPIC_ID, [
    OWNER,
    bot(OTHER_BOT.chatId, "Build runner", 2),
    chatProjection(WORKER_ID, {
      title: "Fix the login redirect",
      chatKind: "agent",
      parentId: BOT.chatId,
      userId: "owner-1",
      hostId: HOST,
      createdAt: 3,
    }),
  ]);
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("task not warm");
  handleHostIds.set(handle, HOST);
  useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  return handle;
}

function selection(text: string): QuoteSelectionSnapshot {
  return {
    text,
    fenceLanguage: null,
    root: document.body,
    range: document.createRange(),
  };
}

function openChatIds(): ReadonlyArray<string> {
  const store = useEpicCanvasStore.getState();
  const tabId = store.resolveTabIdForEpic(EPIC_ID);
  const canvas = tabId === null ? undefined : store.canvasByTabId[tabId];
  return Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
    tile?.type === "chat" ? [tile.id] : [],
  );
}

const draftJson = (address: typeof BOT): string =>
  JSON.stringify(readComposerDraftSnapshot(address).content);

afterEach(() => {
  cleanup();
  coolAllEpics();
  useComposerDraftStore.setState({ drafts: {} });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
});

describe("workerQuoteDestination", () => {
  it("adds the quote and the worker's mention to the owning bot's draft, then opens that bot", () => {
    const handle = warm();
    useComposerDraftStore.getState().replaceDraft(
      BOT,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Already typed" }],
          },
        ],
      },
      null,
    );

    const destination = workerQuoteDestination(handle, HOST, WORKER_ID, HOST);
    assert.isNotNull(destination);
    expect(destination.label).toBe("Quote in Release helper");
    const placed = destination.place(
      { epicId: EPIC_ID, chatId: WORKER_ID },
      selection("Picked words"),
    );
    expect(placed).toBe(true);

    const draft = draftJson(BOT);
    expect(draft).toContain("Already typed");
    expect(draft).toContain("blockquote");
    expect(draft).toContain("Picked words");
    expect(draft).toContain('"type":"mention"');
    expect(draft).toContain(WORKER_ID);
    expect(draftJson(OTHER_BOT)).not.toContain("Picked words");
    expect(openChatIds()).toEqual([BOT.chatId]);
  });

  it("does not fall back to another bot once the owning bot is archived", () => {
    const handle = warm();
    const destination = workerQuoteDestination(handle, HOST, WORKER_ID, HOST);
    assert.isNotNull(destination);
    updateWarmEpicChat(EPIC_ID, { ...OWNER, archivedAt: 500 });

    const placed = destination.place(
      { epicId: EPIC_ID, chatId: WORKER_ID },
      selection("Picked words"),
    );
    expect(placed).toBe(false);

    expect(draftJson(BOT)).not.toContain("Picked words");
    expect(draftJson(OTHER_BOT)).not.toContain("Picked words");
    expect(openChatIds()).toEqual([]);
    expect(workerQuoteDestination(handle, HOST, WORKER_ID, HOST)).toBeNull();
  });
});

// What a tile with a comment not sent yet is kept from: closing by a shortcut
// or from the phone without a question, and giving its place to the next
// preview. Real canvas and draft stores, real `dispatchAction`.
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
  STILL_BEING_SENT_QUESTION,
  UNANSWERED_SAVE_QUESTION,
} from "@/components/comments/__tests__/comment-submit-test-support";
import { closeTaskTile } from "@/lib/bots-in-tasks/open-task-pane";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import {
  registerOpenDraftBox,
  useAnchoredDraftStore,
  type AnchoredCommentDraft,
} from "@/stores/comments/anchored-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import {
  resetTabsStoreForTest,
  seedActiveEpicTabInTabsStore,
} from "@/stores/tabs/test-support/tabs-store-fixtures";

const EPIC_ID = "epic-unsent";

function artifactTile(instanceId: string): EpicNodeRef {
  return {
    id: `spec-${instanceId}`,
    instanceId,
    type: "spec",
    name: instanceId,
    hostId: "host-A",
  };
}

const LEFT = artifactTile("left");
const MIDDLE = artifactTile("middle");
const RIGHT = artifactTile("right");

const WORDS = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "half a thought" }],
    },
  ],
};

/** A draft with one send of the words whose answer never came. */
const UNANSWERED: Partial<AnchoredCommentDraft> = {
  submissions: [
    {
      epicId: EPIC_ID,
      artifactType: "canvas",
      artifactId: "canvas-1",
      content: WORDS,
      quotedText: "",
      anchor: { kind: "artifact" },
    },
  ],
};

/** A comment being written on a canvas or a page shown in `tileId`. */
function writeOnPage(
  tileId: string,
  patch: Partial<AnchoredCommentDraft>,
): void {
  useAnchoredDraftStore.getState().setDraft(EPIC_ID, {
    draftId: "draft-1",
    tileId,
    artifactId: "canvas-1",
    artifactType: "canvas",
    anchor: {
      kind: "element",
      artboard: "boards/home.html",
      elementId: "element",
      label: "p",
    },
    quotedText: "",
    rect: { x: 10, y: 10, width: 100, height: 20 },
    selection: null,
    retargeted: false,
    content: WORDS,
    ...patch,
  });
}

/** A task's tab showing three artifacts, with `active` the one in front. */
function seedTab(active: EpicNodeRef): string {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(EPIC_ID, "Task");
  for (const tile of [LEFT, MIDDLE, RIGHT]) store.openTileInTab(tabId, tile);
  store.openTileInTab(tabId, active);
  seedActiveEpicTabInTabsStore(tabId);
  return tabId;
}

/** The tiles of the task's tab, or `null` once the tab itself is closed. */
function openTiles(tabId: string): string[] | null {
  const { canvasByTabId, openTabOrder } = useEpicCanvasStore.getState();
  if (!openTabOrder.includes(tabId)) return null;
  return Object.keys(canvasByTabId[tabId]?.tilesByInstanceId ?? {}).toSorted();
}

function routerOn(tabId: string): KeybindingRouter {
  return {
    getPathname: () => `/epics/${EPIC_ID}/${tabId}`,
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  };
}

function answerDiscardQuestion(discard: boolean) {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(discard);
  onTestFinished(() => confirm.mockRestore());
  return confirm;
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAnchoredDraftStore.getState().clearDrafts();
  resetTabsStoreForTest();
});

afterEach(() => {
  useAnchoredDraftStore.getState().clearDrafts();
});

describe("a close shortcut over a tile with a comment half written in it", () => {
  it.each([
    { action: "tab.close", front: MIDDLE, left: ["left", "right"] },
    { action: "tab.close-others", front: LEFT, left: ["left"] },
    { action: "tab.close-right", front: LEFT, left: ["left"] },
    { action: "tab.close-all", front: LEFT, left: [] },
    { action: "epic.close", front: LEFT, left: null },
  ] as const)(
    "asks first, and closes nothing on Cancel: $action",
    ({ action, front, left }) => {
      const tabId = seedTab(front);
      writeOnPage(MIDDLE.instanceId, {});
      const confirm = answerDiscardQuestion(false);

      dispatchAction(action, routerOn(tabId));

      expect(confirm).toHaveBeenCalledOnce();
      expect(openTiles(tabId)).toEqual(["left", "middle", "right"]);
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.content,
      ).toEqual(WORDS);

      confirm.mockReturnValue(true);
      dispatchAction(action, routerOn(tabId));

      expect(openTiles(tabId)).toEqual(left);
    },
  );

  it.each([
    { action: "tab.close", front: LEFT, left: ["middle", "right"] },
    { action: "tab.close-others", front: MIDDLE, left: ["middle"] },
    { action: "tab.close-right", front: MIDDLE, left: ["left", "middle"] },
  ] as const)(
    "asks nothing when that tile stays open: $action",
    ({ action, front, left }) => {
      const tabId = seedTab(front);
      writeOnPage(MIDDLE.instanceId, {});
      const confirm = answerDiscardQuestion(false);

      dispatchAction(action, routerOn(tabId));

      expect(confirm).not.toHaveBeenCalled();
      expect(openTiles(tabId)).toEqual(left);
    },
  );
});

describe("the phone's close of a tile", () => {
  it("asks first, and on Cancel keeps the tile and gives the keyboard back to the box", () => {
    const tabId = seedTab(MIDDLE);
    writeOnPage(MIDDLE.instanceId, {});
    const focus = vi.fn();
    onTestFinished(
      registerOpenDraftBox(EPIC_ID, {
        draftId: "draft-1",
        discard: () => false,
        focus,
      }),
    );
    const confirm = answerDiscardQuestion(false);

    closeTaskTile(EPIC_ID, tabId, MIDDLE.instanceId);

    expect(confirm).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledOnce();
    expect(openTiles(tabId)).toEqual(["left", "middle", "right"]);

    confirm.mockReturnValue(true);
    closeTaskTile(EPIC_ID, tabId, MIDDLE.instanceId);

    expect(openTiles(tabId)).toEqual(["left", "right"]);
  });

  it("closes without asking with no words typed yet", () => {
    const tabId = seedTab(MIDDLE);
    writeOnPage(MIDDLE.instanceId, { content: undefined });
    const confirm = answerDiscardQuestion(false);

    closeTaskTile(EPIC_ID, tabId, MIDDLE.instanceId);

    expect(confirm).not.toHaveBeenCalled();
    expect(openTiles(tabId)).toEqual(["left", "right"]);
  });

  // An element sent to a bot on its own has no words, and can still be lost. So
  // can a comment whose save was never answered, whatever the box holds now.
  it.each([
    {
      when: "while the comment is being sent",
      words: "typed",
      patch: { submitting: true },
      question: STILL_BEING_SENT_QUESTION,
    },
    {
      when: "while the comment is being sent",
      words: "none",
      patch: { content: undefined, submitting: true },
      question: STILL_BEING_SENT_QUESTION,
    },
    {
      when: "after a save with no answer",
      words: "typed",
      patch: UNANSWERED,
      question: UNANSWERED_SAVE_QUESTION,
    },
    {
      when: "after a save with no answer",
      words: "none",
      patch: { ...UNANSWERED, content: undefined },
      question: UNANSWERED_SAVE_QUESTION,
    },
  ])(
    "asks in its own sentence $when, with words $words",
    ({ patch, question }) => {
      const tabId = seedTab(MIDDLE);
      writeOnPage(MIDDLE.instanceId, patch);
      const confirm = answerDiscardQuestion(false);

      closeTaskTile(EPIC_ID, tabId, MIDDLE.instanceId);

      expect(confirm).toHaveBeenCalledExactlyOnceWith(question);
      expect(openTiles(tabId)).toEqual(["left", "middle", "right"]);
      expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeDefined();

      confirm.mockReturnValue(true);
      closeTaskTile(EPIC_ID, tabId, MIDDLE.instanceId);

      expect(openTiles(tabId)).toEqual(["left", "right"]);
    },
  );
});

describe("a preview tab a comment is written in", () => {
  it.each([
    { words: "typed", patch: {}, left: ["left", "right"] },
    { words: "none typed yet", patch: { content: undefined }, left: ["right"] },
    {
      words: "none, being sent",
      patch: { content: undefined, submitting: true },
      left: ["left", "right"],
    },
    {
      words: "none, after a save with no answer",
      patch: { ...UNANSWERED, content: undefined },
      left: ["left", "right"],
    },
  ])(
    "leaves $left open after the next preview, with words $words",
    ({ patch, left }) => {
      const store = useEpicCanvasStore.getState();
      const tabId = store.openEpicTab(EPIC_ID, "Task");
      store.openTilePreviewInTab(tabId, LEFT);

      writeOnPage(LEFT.instanceId, patch);
      store.openTilePreviewInTab(tabId, RIGHT);

      expect(openTiles(tabId)).toEqual(left);
    },
  );
});

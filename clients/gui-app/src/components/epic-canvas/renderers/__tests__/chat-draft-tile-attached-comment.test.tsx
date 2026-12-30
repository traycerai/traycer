import {
  bodySeam,
  doc,
  endDraftTileCase,
  EPIC,
  mountDraftTileRig,
  startDraftTileCase,
  USER,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { untilClockless } from "@/__tests__/until-clockless";
import {
  CANVAS_ARTIFACT_ID,
  CANVAS_CHIP_NAME,
  CANVAS_COMMENT,
  showTaskRecords,
  tilesOf,
} from "@/lib/comments/__tests__/attached-comment-test-support";
import { paneLayout } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  changeChatDraft,
  editChatDraft,
  readChatDraft,
} from "@/stores/task-bots/chat-draft-store";

const TYPED = "build it";

beforeEach(startDraftTileCase);
afterEach(endDraftTileCase);

/** A New bot tab holding typed words and a comment attached from a canvas. */
async function mountWithComment() {
  bodySeam.realBody = true;
  const rig = await mountDraftTileRig({
    thread: null,
    remoteHosts: [],
    rows: [],
    handlers: {},
    prepareDraft: async (created) => {
      await editChatDraft(created, { content: doc(TYPED) });
      await changeChatDraft(created, (current) => ({
        ...current,
        revision: current.revision + 1,
        browserAnnotations: [CANVAS_COMMENT],
      }));
    },
  });
  showTaskRecords(EPIC, "loaded");
  const chip = await screen.findByRole("button", { name: CANVAS_CHIP_NAME });
  const layout = () => {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[rig.tabId];
    if (canvas === undefined) throw new Error("the task has no canvas");
    return paneLayout(canvas).map((pane) => pane.tabs);
  };
  return { rig, chip, layout };
}

describe("the chip of an attached comment in a New bot tab", () => {
  it("opens the artifact beside the tab and keeps the words and the chip", async () => {
    const { rig, chip, layout } = await mountWithComment();
    const before = await readChatDraft(USER, rig.draft.id);

    await userEvent.click(chip);

    expect(layout()).toEqual([[rig.draft.id], [CANVAS_ARTIFACT_ID]]);
    expect(screen.getByTestId("composer-editor").textContent).toBe(TYPED);
    expect(
      screen.getByRole("button", { name: CANVAS_CHIP_NAME }),
    ).toBeDefined();
    expect(await readChatDraft(USER, rig.draft.id)).toMatchObject({
      content: before?.content,
      browserAnnotations: [CANVAS_COMMENT],
    });
  });

  it("only removes the comment from its X", async () => {
    const { rig, layout } = await mountWithComment();
    const card = screen.getByTestId("browser-annotation-card");
    expect(card.querySelector("button button")).toBeNull();

    await userEvent.click(
      within(card).getByRole("button", { name: "Remove annotation" }),
    );
    await untilClockless(
      () => screen.queryByTestId("browser-annotation-card") === null,
    );

    expect(tilesOf(rig.tabId, CANVAS_ARTIFACT_ID)).toEqual([]);
    expect(layout()).toEqual([[rig.draft.id]]);
    expect(screen.getByTestId("composer-editor").textContent).toBe(TYPED);
    expect(
      (await readChatDraft(USER, rig.draft.id))?.browserAnnotations,
    ).toEqual([]);
  });
});

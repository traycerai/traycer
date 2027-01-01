import { expect, it } from "vitest";
import { prepareDraftTake } from "../draft-takes";

const canvasComment = {
  annotationId: "canvas",
  source: { kind: "canvas" },
};
const pageComment = {
  annotationId: "page",
  source: { kind: "browser" },
};

function row(browserAnnotations: readonly object[]) {
  return {
    draftId: "draft",
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "sent" }] },
      ],
    },
    browserAnnotations,
    generation: 1,
    syncedGeneration: 0,
  };
}

/** Takes a message whose row a sibling has since edited to hold `siblings`. */
function keptBeside(siblings: readonly object[]): string | null | undefined {
  return prepareDraftTake(
    {
      address: { kind: "chat-composer", key: '["task","chat"]' },
      draftId: "draft",
      row: JSON.stringify({
        ...row([pageComment, canvasComment]),
        canvasWindowId: "w1",
      }),
      clearRevision: 0,
      observedEditId: null,
    },
    {
      draftId: "draft",
      row: JSON.stringify(row(siblings)),
      editId: "sibling:1",
      used: true,
      leased: true,
    },
    0,
  )?.kept;
}

it("keeps nothing back when a sibling's row lacks only the canvas comments", () => {
  expect(keptBeside([pageComment])).toBeNull();
});

it("keeps a sibling's row back when it lacks a comment of another kind", () => {
  expect(keptBeside([])).toEqual(expect.any(String));
});

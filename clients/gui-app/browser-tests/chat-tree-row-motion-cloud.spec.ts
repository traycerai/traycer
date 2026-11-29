import { expect } from "@playwright/test";
import {
  ROW_PITCH,
  expectSlides,
  expectVanishesWithoutFade,
  openTree,
  recordCloud,
  seedCloud,
  type CloudSpec,
  type Shape,
  test,
} from "./support/chat-tree-motion.ts";

// A cloud row: a chat the task has in the cloud and this computer does not
// hold, drawn from the cloud list. An open cloud orchestrator holds its
// subagents as rows under it.

const LOCAL_ONLY: Shape = { roots: ["a"], children: {}, updatedAt: undefined };
const ORCHESTRATOR: CloudSpec = { id: "orch", parentId: null };
const SUBAGENTS: readonly CloudSpec[] = ["s1", "s2", "s3"].map((id) => ({
  id,
  parentId: ORCHESTRATOR.id,
}));
/** A cached answer that is applied in the render the write causes. */
const FRAME_BY_WHICH_IT_IS_GONE = 3;

test.describe("virtual chat tree: cloud rows", () => {
  test("a subagent removed from an open cloud orchestrator vanishes without fading", async ({
    page,
  }) => {
    await openTree(page, LOCAL_ONLY, 0, "a");
    await seedCloud(page, [ORCHESTRATOR, ...SUBAGENTS]);
    for (const { id } of [ORCHESTRATOR, ...SUBAGENTS]) {
      await expect(
        page.getByTestId(`epic-sidebar-cloud-item-${id}`),
      ).toBeVisible();
    }
    const recording = await recordCloud(page, [
      ORCHESTRATOR,
      SUBAGENTS[0],
      SUBAGENTS[2],
    ]);
    expectVanishesWithoutFade(recording, "s2", FRAME_BY_WHICH_IT_IS_GONE);
    // Its sibling below slides up into the slot.
    expectSlides(recording, "s3", -ROW_PITCH);
  });
});

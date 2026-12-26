import { expect, it, vi } from "vitest";
import { harness } from "./mirrored-draft-delivery.fixture";
import {
  connect,
  ids,
  landedIds,
  listedRows,
  noBlobs,
  openWindow,
} from "./draft-listing-window";

/** Every question of a listing that stops the window until main answers it. */
async function questionsFor(
  kind: "composer" | "landing",
  count: number,
): Promise<number> {
  const { renderer, bridge } = await openWindow();
  const rows = await listedRows(kind, count);
  const call = vi.spyOn(renderer.landingSends, "call");
  const clearRead = vi.spyOn(bridge, "currentClearRevision");
  await connect(renderer, rows, noBlobs).subscribed;
  expect(landedIds(renderer)).toEqual(ids(rows));
  // Both kinds of question were counted.
  expect(clearRead).toHaveBeenCalled();
  const checks = call.mock.calls.filter(
    ([request]) =>
      request.kind === "check-draft" || request.kind === "check-drafts",
  );
  expect(checks).not.toEqual([]);
  return checks.length + clearRead.mock.calls.length;
}

it.each(["composer", "landing"] as const)(
  "asks main the same number of questions for 3 and for 40 listed %s rows",
  async (kind) => {
    const few = await questionsFor(kind, 3);
    for (const dispose of harness.cleanup.splice(0).reverse()) dispose();
    await harness.retirements?.close();
    await harness.preferences?.close();

    expect(await questionsFor(kind, 40)).toBe(few);
  },
);

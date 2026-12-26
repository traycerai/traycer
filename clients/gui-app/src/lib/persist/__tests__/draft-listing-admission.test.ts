import { expect, it, vi } from "vitest";
import { harness } from "./mirrored-draft-delivery.fixture";
import {
  afterBatch,
  connect,
  landedIds,
  listedRows,
  noBlobs,
  openWindow,
} from "./draft-listing-window";

it.each(["composer", "landing"] as const)(
  "lands no listed %s row after a Clear main accepted and the window has not heard of",
  async (kind) => {
    const { renderer, bridge } = await openWindow();
    const rows = await listedRows(kind, 3);
    const accepted = bridge.currentClearRevision() + 1;
    afterBatch(
      renderer,
      () => true,
      () => {
        vi.spyOn(bridge, "currentClearRevision").mockReturnValue(accepted);
        return [];
      },
    );
    const host = connect(renderer, rows, noBlobs);

    // Returns once the first listing is over; the next one stops at its start.
    await host.session.refresh();

    expect(host.listings).toEqual([[]]);
    expect(landedIds(renderer)).toEqual([]);
  },
);

it.each(["composer", "landing"] as const)(
  "leaves out a %s draft main retired between the listing's opening and its install",
  async (kind) => {
    const { renderer } = await openWindow();
    const rows = await listedRows(kind, 3);
    afterBatch(
      renderer,
      () => true,
      () => ["listed-1"],
    );

    await connect(renderer, rows, noBlobs).subscribed;

    expect(landedIds(renderer)).toEqual(["listed-0", "listed-2"]);
  },
);

it("asks main again for the landing rows after a successor's writes", async () => {
  const { renderer, bridge } = await openWindow();
  const [first, second, third] = await listedRows("landing", 3);
  // A successor installs between the plain rows, so the first is written alone.
  const successor = { ...second, supersedes: "superseded-draft" };
  const accepted = bridge.currentClearRevision() + 1;
  const unsubscribe = renderer.landingDrafts.useLandingDraftStore.subscribe(
    ({ drafts }) => {
      if (!drafts.some((draft) => draft.id === first.draftId)) return;
      unsubscribe();
      vi.spyOn(bridge, "currentClearRevision").mockReturnValue(accepted);
    },
  );
  harness.cleanup.push(unsubscribe);
  const host = connect(renderer, [first, successor, third], noBlobs);

  await host.session.refresh();

  expect(landedIds(renderer)).toContain(first.draftId);
  expect(landedIds(renderer)).not.toContain(third.draftId);
});

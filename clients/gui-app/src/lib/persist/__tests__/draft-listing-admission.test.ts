import { expect, it, vi } from "vitest";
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

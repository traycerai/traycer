/**
 * Everything the six views draw, held to the rules of `office-rules.test.ts` by
 * the kinds in `office-drawn-kinds.ts`.
 */
import { describe, expect, it } from "vitest";
import {
  faultsAfter,
  officeMiscounts,
  openedAt,
  type OpenedOffice,
} from "@/lib/comm-graph/office/__tests__/office-drawn-checks";
import { stopsAlong } from "@/lib/comm-graph/office/__tests__/office-drawn-trips";
import {
  INDEXES,
  inputFor,
  POSITIONS,
  seeded,
  SIZES,
  sizeName,
  tripSizes,
} from "@/lib/comm-graph/office/__tests__/office-positions";
import type {
  OfficeAgentStatus,
  OfficeSceneInput,
  OfficeSize,
} from "@/lib/comm-graph/office/office-types";
import { OFFICE_VIEW_IDS } from "@/lib/comm-graph/office/views/office-view";

/** One sync of a trip: where to, in which window, and whether all has come in. */
interface Stop {
  readonly at: number;
  readonly size: OfficeSize;
  readonly isSettled: boolean;
}

/** Whoever has a desk, a bed, a chair or a place at the counter to go to. */
const STATES: ReadonlyArray<OfficeAgentStatus> = [
  "working",
  "idle",
  "awaiting",
  "idle",
  "failure",
  "idle",
  "attention",
  "background",
  "archived",
];

/** People change what they are doing from one position to the next. */
function stopInput({ at, isSettled, size }: Stop): OfficeSceneInput {
  const input = inputFor(at, size);
  return {
    ...input,
    statusById: new Map(
      input.agents.map((one, index) => [
        one.id,
        STATES[(index + at) % STATES.length],
      ]),
    ),
    feedSettled: isSettled,
  };
}

describe.each(OFFICE_VIEW_IDS)("%s view: all that is drawn", (viewId) => {
  const known = new Map<string, OpenedOffice>();
  function opened(stop: Stop): OpenedOffice {
    const key = JSON.stringify(stop);
    const found = known.get(key) ?? openedAt(viewId, stopInput(stop));
    known.set(key, found);
    return found;
  }

  /** What breaks a rule on the way, or at a stop against an office opened there. */
  function faultsOn(
    stops: ReadonlyArray<Stop>,
    lookAt: ReadonlyArray<number>,
  ): ReadonlyArray<string> {
    const faults: string[] = [];
    let index = 0;
    for (const trip of stopsAlong(viewId, stops.map(stopInput))) {
      const name = stops
        .slice(0, index + 1)
        .map(({ at, size }) => `${at} at ${sizeName(size)}`)
        .join(", ");
      const found = lookAt.includes(index)
        ? faultsAfter(trip, opened(stops[index]))
        : [];
      for (const [kind, texts] of found) {
        faults.push(...texts.map((text) => `${name}: ${kind}: ${text}`));
      }
      index += 1;
    }
    return faults;
  }

  /** There and back again, looked at on both. */
  function faultsOnTheRoundTrip(from: Stop, to: Stop): ReadonlyArray<string> {
    return faultsOn([from, to, from], [1, 2]);
  }

  it("goes by the rule of its kind, reached from elsewhere or gone back to", () => {
    const faults = INDEXES.flatMap((at) =>
      INDEXES.slice(at + 1).flatMap((other) => {
        const size = SIZES[(at + other) % SIZES.length];
        const [one, two] = [at, other].map((index) => ({
          at: index,
          size,
          isSettled: true,
        }));
        return other % 2 === 0
          ? faultsOnTheRoundTrip(one, two)
          : faultsOnTheRoundTrip(two, one);
      }),
    );

    expect(faults).toEqual([]);
  });

  it("goes by the rule of its kind in a window that was resized", () => {
    const faults = INDEXES.flatMap((at) =>
      faultsOn(
        // Each size after each other one, half of them at every position.
        (at % 2 === 0
          ? [...SIZES, SIZES[0]]
          : [...SIZES, SIZES[0]].reverse()
        ).map((size) => ({ at, size, isSettled: true })),
        [1, 2, 3],
      ),
    );

    expect(faults).toEqual([]);
  });

  it("goes by the rule of its kind after a longer trip that began before all had come in", () => {
    const random = seeded(8192);
    const below = (count: number) => Math.floor(random() * count);
    const faults = Array.from({ length: 12 }, () => {
      const sizes = tripSizes(3 + below(3), below);
      const settlesAt = below(sizes.length);
      return faultsOn(
        sizes.map((size, step) => ({
          at: below(POSITIONS.length),
          size,
          isSettled: step >= settlesAt,
        })),
        [sizes.length - 1],
      );
    }).flat();

    expect(faults).toEqual([]);
  });

  it("has every number right in an office just opened", () => {
    const wrong = INDEXES.flatMap((at) =>
      SIZES.flatMap((size) =>
        officeMiscounts(opened({ at, size, isSettled: true }).office),
      ),
    );

    expect(wrong).toEqual([]);
  });
});

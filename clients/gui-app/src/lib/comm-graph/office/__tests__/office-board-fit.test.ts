/**
 * The absolute property required of a board: what it says is never wider than
 * its own tiles and what it takes from the plate beside it, and a board that
 * counts always says a number. `office-signs.test.ts` pins single boards; this
 * file runs the property over every real view's real plan.
 */
import { busyAgentIds } from "@/lib/comm-graph/office/__tests__/busy-agent-ids";
import { describe, expect, it } from "vitest";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import {
  OFFICE_SIGN_FONT_PX,
  OFFICE_SIGN_LETTER_SPACING_EM,
  OFFICE_SIGN_PADDING_X,
  officeBoardWidthPx,
  officeSignsToDraw,
  type OfficeSignToDraw,
} from "@/lib/comm-graph/office/office-signs";
import { makeTestEpic } from "@/lib/comm-graph/office/office-test-epic";
import type {
  OfficeAgentStatus,
  OfficeLayout,
  OfficeSign,
  OfficeViewId,
} from "@/lib/comm-graph/office/office-types";
import {
  OFFICE_VIEW_IDS,
  OFFICE_VIEWS,
} from "@/lib/comm-graph/office/views/office-view";

/**
 * NOTHING IN ANY WARD, AND NO ARCHIVE TALLY: what a case that is not about the
 * civic signs hands the resolver.
 *
 * The storeys passed beside it are the real plan's, so a civic sign that does
 * appear still resolves against its own room - it just counts nobody.
 */
const NO_CIVIC_COUNTS = {
  occupiedByRoom: new Map<string, number>(),
};

/** A stopped clock with motion unreduced: no sign in these cases blinks. */
const STILL_SIGN_CLOCK = { nowMs: 0, reducedMotion: false };

/**
 * A plate's width in the face it is ACTUALLY DRAWN IN, derived the same way
 * `office-signs.test.ts` derives it rather than hard-coded: `ctx.letterSpacing`
 * counts towards `measureText` as well as the painted glyphs, so leaving the
 * tracking out under-reports every plate by the exact margin that separates a
 * rung that fits from one that overflows the room it names.
 */
const MONOSPACE_ADVANCE_EM = 0.6;
const CHAR_PX =
  OFFICE_SIGN_FONT_PX * (MONOSPACE_ADVANCE_EM + OFFICE_SIGN_LETTER_SPACING_EM);
const PLATE_PADDING_PX = OFFICE_SIGN_PADDING_X * 2;
function measure(text: string): number {
  return text.length * CHAR_PX + PLATE_PADDING_PX;
}

/** The supported lod-1 zoom range: its inclusive lower boundary, unity, and its upper end. */
const ZOOMS: ReadonlyArray<number> = [0.7, 1, 1.6];

/** Cycled onto the real population so the HQ board's named rungs are exercised. */
const SINGLE_WORD_NAMES: ReadonlyArray<string> = [
  "Alpha",
  "Beta",
  "Gamma",
  "Delta",
  "Epsilon",
  "Zeta",
  "Eta",
  "Theta",
];
const TWO_WORD_NAMES: ReadonlyArray<string> = [
  "Alpha One",
  "Beta Two",
  "Gamma Three",
  "Delta Four",
  "Epsilon Five",
  "Zeta Six",
  "Eta Seven",
  "Theta Eight",
];

interface NamePool {
  readonly label: string;
  readonly names: ReadonlyArray<string>;
}

const NAME_POOLS: ReadonlyArray<NamePool> = [
  { label: "single-word", names: SINGLE_WORD_NAMES },
  { label: "two-word", names: TWO_WORD_NAMES },
];

function namesFor(
  agentIds: ReadonlyArray<string>,
  pool: ReadonlyArray<string>,
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  agentIds.forEach((agentId, index) => {
    names.set(agentId, pool[index % pool.length]);
  });
  return names;
}

interface RealBoardPlan {
  readonly layout: OfficeLayout;
  /** Every board this view's real plan produced, at a real (309-agent, mixed-status) population. */
  readonly boardSigns: ReadonlyArray<OfficeSign>;
  readonly statusById: ReadonlyMap<string, OfficeAgentStatus>;
  readonly visibleAgentIds: ReadonlySet<string>;
}

/**
 * A real plan for `viewId`, built the way `office-signs.test.ts`'s
 * `realObliqueSigns` builds one, generalized to every view rather than just
 * the oblique pair: `makeTestEpic` -> `partitionOfficePopulation` -> the
 * view's own `plan`. 309 agents at a mixed roster of statuses is the
 * recording's own scale, and large enough that every view which produces a
 * board at all produces one here.
 */
function realBoardPlanFor(viewId: OfficeViewId): RealBoardPlan {
  const epic = makeTestEpic("triage", 309, 1);
  const statusById = new Map(epic.statusById);
  const partition = shownOfficePopulation({
    agents: epic.agents,
    namedAgentIds: busyAgentIds(statusById),
  });
  const layout = OFFICE_VIEWS[viewId].plan({
    agents: epic.agents,
    partition,
    activityById: new Map(),
    occupancy: new Map(),
    needsCapacity: [],
    placesHad: new Map(),
    atWork: new Set(),
    viewport: { width: 1040, height: 700 },
    previous: null,
    draft: null,
  });
  const boardSigns = layout.signs.filter(
    (sign) => sign.kind === "board" || sign.kind === "hq-board",
  );
  const visibleAgentIds = new Set(epic.agents.map((agent) => agent.id));
  return { layout, boardSigns, statusById, visibleAgentIds };
}

/** The one sign as `officeSignsToDraw` draws it at `zoom`. */
function drawnBoard(args: {
  readonly viewId: OfficeViewId;
  readonly plan: RealBoardPlan;
  readonly sign: OfficeSign;
  readonly nameById: ReadonlyMap<string, string>;
  readonly zoom: number;
}): OfficeSignToDraw {
  const { nameById, plan, sign, viewId, zoom } = args;
  const [drawn] = officeSignsToDraw({
    floors: plan.layout.floors,
    civicTally: NO_CIVIC_COUNTS,
    clock: STILL_SIGN_CLOCK,
    signs: [sign],
    visibleAgentIds: plan.visibleAgentIds,
    statusById: plan.statusById,
    nameById,
    hostNameById: new Map(),
    projector: OFFICE_VIEWS[viewId].painter.projector(plan.layout),
    lod: 1,
    zoom,
    measure,
  });
  return drawn;
}

/** `null` for a board that keeps the property, and what breaks it otherwise. */
function offenderFor(drawn: OfficeSignToDraw, zoom: number): string | null {
  const { shiftLeftPx, sign, text } = drawn;
  // It stands left by half of what it takes.
  const available = officeBoardWidthPx(sign, zoom) + shiftLeftPx * 2;
  const counts = sign.kind === "board";
  const says = counts ? /\d/.test(text) : text !== "";
  if (says && measure(text) <= available + 1e-9) return null;
  return `${sign.kind}/widthTiles=${sign.widthTiles}/zoom=${zoom}: "${text}" measures ${measure(text)}px of ${available}px`;
}

describe("a board stays within its tiles and what it takes of the plate beside it", () => {
  it("says something that fits there, at every supported zoom, on every real board of every real view", () => {
    const offenders: string[] = [];
    let combinationsChecked = 0;
    const distinctWidthTiles = new Set<number>();

    for (const viewId of OFFICE_VIEW_IDS) {
      const plan = realBoardPlanFor(viewId);
      for (const pool of NAME_POOLS) {
        const nameById = namesFor([...plan.visibleAgentIds], pool.names);
        for (const sign of plan.boardSigns) {
          distinctWidthTiles.add(sign.widthTiles);
          for (const zoom of ZOOMS) {
            combinationsChecked += 1;
            const offender = offenderFor(
              drawnBoard({ viewId, plan, sign, nameById, zoom }),
              zoom,
            );
            offenders.push(
              ...(offender === null ? [] : [`${viewId}: ${offender}`]),
            );
          }
        }
      }
    }

    // Not vacuous: real boards, at more than one width, were actually
    // exercised - otherwise an empty `offenders` array would prove nothing.
    expect(combinationsChecked).toBeGreaterThan(0);
    expect(distinctWidthTiles.size).toBeGreaterThan(1);

    expect(offenders).toEqual([]);
  });

  it("sees at least one board-producing view and knows which views produce none", () => {
    // Not every registered view places a `board`/`hq-board` sign at all -
    // Floor, Campus and City currently name their rooms with a `plate` sign
    // instead and carry no summary board. Recorded as an explicit assertion
    // rather than left implicit, so a view that starts emitting boards (or
    // stops) is a deliberate, visible change to this suite rather than a
    // silent shift in what the property above actually covers.
    const viewsWithBoards = OFFICE_VIEW_IDS.filter(
      (viewId) => realBoardPlanFor(viewId).boardSigns.length > 0,
    );
    expect(viewsWithBoards).toEqual(["towers", "building", "mission-control"]);
  });

  it("mission control's board sign is always the HQ board, never a plain per-team board", () => {
    const { boardSigns } = realBoardPlanFor("mission-control");
    expect(boardSigns.length).toBeGreaterThan(0);
    expect(boardSigns.every((sign) => sign.kind === "hq-board")).toBe(true);
  });

  it("says how many on a one-tile board at the lowest lettered zoom", () => {
    const viewId: OfficeViewId = "towers";
    const plan = realBoardPlanFor(viewId);
    const sign = plan.boardSigns.find((one) => one.widthTiles === 1);
    if (sign === undefined) {
      throw new Error(
        `expected ${viewId}'s real plan to place a one-tile board`,
      );
    }

    const drawn = drawnBoard({
      viewId,
      plan,
      sign,
      nameById: new Map(),
      zoom: 0.7,
    });

    expect(drawn.text).toBe(`${sign.agentIds.length}`);
  });
});

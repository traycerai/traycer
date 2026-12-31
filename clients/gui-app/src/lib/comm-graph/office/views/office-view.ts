/**
 * Keep views pure. OfficeScene runs the simulation, and the scene and
 * renderer own caches because they know when to discard them.
 * Plan in tiles with stable IDs. Auto measures with the same packing rules
 * without building a walkable layout. The painter projects it into sprites.
 */
import type { GuiHarnessId } from "@traycer/protocol/persistence/epic/foundation";
import type { OfficePopulation } from "@/lib/comm-graph/office/office-population";
import type {
  OfficeDeskLoans,
  OfficeSpareDesks,
} from "@/lib/comm-graph/office/office-spare-desks";
import {
  TOWERS_VIEW,
  BUILDING_VIEW,
} from "@/lib/comm-graph/office/views/oblique/oblique-plan";
import { floorPainter } from "@/lib/comm-graph/office/views/floor/floor-painter";
import { measureFloor } from "@/lib/comm-graph/office/views/floor/floor-measure";
import {
  planFloor,
  redressFloor,
} from "@/lib/comm-graph/office/views/floor/floor-plan";
import { MISSION_CONTROL_VIEW } from "@/lib/comm-graph/office/views/mission-control/mission-control-view";
import { CAMPUS_VIEW } from "@/lib/comm-graph/office/views/isometric/campus-plan";
import { CITY_VIEW } from "@/lib/comm-graph/office/views/isometric/city-plan";
import type {
  OfficeAgentInput,
  OfficeAgentStatus,
  OfficeDrawable,
  OfficeErrandSpot,
  OfficeLayout,
  OfficeLod,
  OfficeModelTier,
  OfficePoint,
  OfficeRect,
  OfficeSeat,
  OfficeSize,
  OfficeTileRect,
  OfficeViewId,
  OfficeWorldDrawable,
} from "@/lib/comm-graph/office/office-types";
import { OFFICE_VIEW_IDS } from "@/lib/comm-graph/office/office-view-vocabulary";

/**
 * What an office SAYS at one play position, as against where it puts people.
 * Both are computed from the messages around that position and from nothing
 * else, so they are the same however the position was reached.
 */
export interface OfficeFacts {
  /** Every agent with a place, not only the ones visible at the cursor. */
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  /** HQ, teams and solos per host, and who a message names. */
  readonly partition: OfficePopulation;
  /** Edge counts over the displayed graph. Only City's heights read it. */
  readonly activityById: ReadonlyMap<string, number>;
  /**
   * The canvas in CSS pixels. A shape decision reads the aspect ONCE and
   * freezes it, because a plan that re-read it would re-shape the office every
   * time the window changed size. How many desks stand empty follows the window.
   */
  readonly viewport: OfficeSize;
}

/**
 * Everything a plan is allowed to know. It is the whole input: a plan that
 * reached for anything else would be reading state the scene owns, and two
 * plans of the same input have to be the same layout for scrub-back to work.
 */
export interface OfficePlanInput extends OfficeFacts {
  /**
   * `seatId` to `agentId` from the seat book. A seat named here is SPOKEN
   * FOR - the plan may move it, but it may not give it to somebody else.
   */
  readonly occupancy: ReadonlyMap<string, string>;
  /**
   * `seatId` to those whose last desk or cubby it was, the best claim first. It is
   * the first one's again who has a use for it: before anybody who is new, and
   * before anybody who was only given it to come to. Whoever is not there yields
   * to somebody who is, and stays there.
   */
  readonly placesHad: ReadonlyMap<string, ReadonlyArray<string>>;
  /** Whoever is there and at work, whom the desk they had is left free for. */
  readonly atWork: ReadonlySet<string>;
  /** Agents the book could not seat; this plan has to make room for them. */
  readonly needsCapacity: ReadonlyArray<string>;
  /** Exactly one layout back, never a chain. */
  readonly previous: OfficeLayout | null;
  /**
   * What was drawn while the first messages were still on their way, for the
   * plan that replaces it. Nobody keeps a seat from it, but the office is as
   * wide, has as many desks, beds and chairs, and stands on every computer that
   * it did. `null` for every other plan.
   */
  readonly draft: OfficeLayout | null;
}

export type OfficePlanFn = (input: OfficePlanInput) => OfficeLayout;

/**
 * The size the plan WOULD come to, in world pixels. Auto compares this against
 * the canvas, so it must follow the plan's own packing arithmetic - a measure
 * that guessed would pick a view the plan then contradicts.
 */
export type OfficeMeasureFn = (input: OfficePlanInput) => OfficeSize;

/**
 * Tiles to canvas points, for one layout. Built once per layout and immutable:
 * every point the scene emits goes through it, so a projector that changed
 * under the scene would move things that had not moved.
 */
export interface OfficeProjector {
  /** Fractional tiles are allowed - a walker is between two of them. */
  readonly project: (col: number, row: number) => OfficePoint;
  /**
   * The union of every projected drawable, origin folded in so nothing in the
   * layout ever projects to a negative coordinate.
   */
  readonly bounds: OfficeRect;
  /** How far above the floor a seat sits - City rooftops; `0` everywhere else. */
  readonly seatLift: (seat: OfficeSeat) => number;
}

/**
 * What one desk currently LOOKS like, as the scene sees it. The painter is
 * pure, so everything that varies with the simulation arrives here rather than
 * being looked up: a painter holds no reference to the scene.
 */
export interface OfficeDeskState {
  /** Who sits here, or `null` for a reserve seat nobody has taken. */
  readonly agentId: string | null;
  /** The occupant's display name, or `null` where nobody sits here. */
  readonly name: string | null;
  readonly status: OfficeAgentStatus;
  /** Archived and gone: the desk wears a dust sheet and a box beside it. */
  readonly sheeted: boolean;
  /** Unanswered requests piled on the desk; `0` draws no stack. */
  readonly openRequests: number;
  /** Which frame a lit screen is on, so a working monitor flickers. */
  readonly screenFrame: 0 | 1;
  /** The logo on the nameplate, or `null` for a record that carries none. */
  readonly harnessId: GuiHarnessId | null;
  /** Decides the screen: laptop, single monitor, or dual wide. */
  readonly modelTier: OfficeModelTier;
  /**
   * The occupant's TEAM, as the partition names it - the lead's agent id, and
   * the same id a solo stranded on another host still carries, so the two read
   * as one team across two buildings. `null` for HQ, an unattributed solo and
   * an empty seat.
   *
   * A painter that tints by team (the quiet stack's silhouettes) reads it; the
   * Floor, whose rooms ARE the teams, does not.
   */
  readonly accentId: string | null;
  /**
   * An empty desk that says so in words, for the others of its row as well;
   * absent means it does not.
   */
  readonly saysReserve?: boolean;
}

/**
 * How a view is DRAWN. `depth` is the one structural choice: a `layered`
 * painter emits props and then actors, as the office always has; a `world`
 * painter emits one depth-ordered stream because its props and its characters
 * genuinely interleave and no amount of sorting actors alone can fix that.
 */
export interface OfficePainter {
  readonly depth: "layered" | "world";
  readonly projector: (layout: OfficeLayout) => OfficeProjector;
  /** One chunk of floor. At lod 0 this is a block map, not tiles. */
  readonly floor: (
    layout: OfficeLayout,
    tiles: OfficeTileRect,
    lod: OfficeLod,
  ) => ReadonlyArray<OfficeDrawable>;
  readonly seatProps: (
    layout: OfficeLayout,
    seat: OfficeSeat,
    state: OfficeDeskState,
    lod: OfficeLod,
  ) => ReadonlyArray<OfficeWorldDrawable>;
  /**
   * For civic hit regions, use the painter's world depth or
   * OFFICE_FLOOR_PASS_DEPTH for floor art. A null result means no region.
   * Never borrow the owner's desk depth for a bed. Culling the distant desk
   * would lose the bed's hover, click and Find bounds.
   * A null callback leaves depth to the owner's props (oblique draws its
   * own civic art). Layered painters use draw order instead.
   */
  readonly seatDepth:
    | ((layout: OfficeLayout, seat: OfficeSeat) => number | null)
    | null;
  readonly spotProps: (
    layout: OfficeLayout,
    spot: OfficeErrandSpot,
    lod: OfficeLod,
  ) => ReadonlyArray<OfficeWorldDrawable>;
  /**
   * LOD 0 block overhang in projected pixels. Inverse projection can miss
   * corners outside a block's tiles. Report zero for blocks that fit.
   * A global sprite margin would widen queries at every zoom level and
   * include invisible rows in Mission control's counts.
   */
  readonly blockOverhangPx: (layout: OfficeLayout) => number;
}

/** One view, whole. Stateless: the registry hands the same value out forever. */
export interface OfficeView {
  readonly id: OfficeViewId;
  /** What the picker calls it. */
  readonly label: string;
  /** One line under the label, saying what this view is good for. */
  readonly description: string;
  readonly plan: OfficePlanFn;
  /**
   * Whether this layout still has somebody where the facts no longer put them,
   * so that a plan is owed although nobody arrived. `comingTo` is the seat of
   * each who is there and has not been at it yet: one that a team who is there has
   * by now is not theirs. `null` for a view that waits for an arrival, because its
   * plan moves everybody.
   */
  readonly owesPlan:
    | ((
        layout: OfficeLayout,
        facts: OfficeFacts,
        comingTo: ReadonlyMap<string, OfficeSeat>,
      ) => boolean)
    | null;
  /**
   * The same layout brought up to date with the facts, moving nobody and no
   * tile; the very layout it was given when it already says them.
   */
  readonly redress: (layout: OfficeLayout, facts: OfficeFacts) => OfficeLayout;
  /**
   * The desks to draw with nobody at them: as many as an office opened now would
   * have to spare for whoever is here, however large this one has grown.
   * `null` for a view whose plan gives every desk to somebody.
   */
  readonly spareDesks:
    | ((
        layout: OfficeLayout,
        facts: OfficeFacts,
        loans: OfficeDeskLoans,
      ) => OfficeSpareDesks)
    | null;
  readonly measure: OfficeMeasureFn;
  readonly painter: OfficePainter;
}

/**
 * Register each view here and in OfficeViewId so omissions fail to compile.
 */
export const OFFICE_VIEWS: Readonly<Record<OfficeViewId, OfficeView>> = {
  floor: {
    id: "floor",
    label: "Floor",
    description:
      "One walled cabin per team on a single storey. Every desk is drawn; best up to a few dozen agents.",
    plan: planFloor,
    owesPlan: null,
    redress: redressFloor,
    spareDesks: null,
    measure: measureFloor,
    painter: floorPainter,
  },
  towers: TOWERS_VIEW,
  building: BUILDING_VIEW,
  "mission-control": MISSION_CONTROL_VIEW,
  campus: CAMPUS_VIEW,
  city: CITY_VIEW,
};

/**
 * The vocabulary owns the IDs so settings and tile schemas can read them
 * without importing every planner and painter. Keep the registry in the
 * same order for office-view-registry-vocabulary.test.ts.
 */
export { OFFICE_VIEW_IDS };

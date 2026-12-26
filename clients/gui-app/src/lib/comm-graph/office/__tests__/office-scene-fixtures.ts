import {
  partitionOfficePopulation,
  type OfficePopulation,
} from "@/lib/comm-graph/office/office-population";
import { officeAgent } from "@/lib/comm-graph/office/__tests__/office-agent-fixtures";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import type {
  OfficeAgentInput,
  OfficeAgentStatus,
  OfficeLayout,
  OfficeRect,
  OfficeSceneInput,
  OfficeSeat,
} from "@/lib/comm-graph/office/office-types";
import type {
  OfficeDeskState,
  OfficeView,
} from "@/lib/comm-graph/office/views/office-view";

export function agent(
  id: string,
  parentId: string | null,
  createdAt: number,
): OfficeAgentInput {
  return officeAgent({ id, parentId, createdAt });
}

/** An HQ, three teams under it and one solo. */
export const HQ = agent("hq", null, 10);
export const TEAM_A = [
  agent("a", "hq", 11),
  agent("a1", "a", 12),
  agent("a2", "a", 13),
];
export const TEAM_B = [agent("b", "hq", 14), agent("b1", "b", 15)];
export const TEAM_C = [agent("c", "hq", 16), agent("c1", "c", 17)];
export const SOLO = agent("s", "hq", 18);

export const EVERYONE = [HQ, ...TEAM_A, ...TEAM_B, ...TEAM_C, SOLO];

export const ALL_TEAMS_TALKING = ["a1", "b1", "c1"];

export interface Picture {
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  readonly named: ReadonlyArray<string>;
  readonly activity: ReadonlyMap<string, number>;
  readonly statusById: ReadonlyMap<string, OfficeAgentStatus>;
}

export const PICTURE: Picture = {
  agents: EVERYONE,
  named: ALL_TEAMS_TALKING,
  activity: new Map(),
  statusById: new Map(),
};

export function partitionOf(picture: Picture): OfficePopulation {
  return shownOfficePopulation({
    agents: picture.agents,
    namedAgentIds: new Set(picture.named),
  });
}

export function inputOf(picture: Picture): OfficeSceneInput {
  return {
    agents: picture.agents,
    visibleAgentIds: new Set(picture.agents.map((one) => one.id)),
    statusById: picture.statusById,
    partition: partitionOf(picture),
    activityById: picture.activity,
    viewport: { width: 1040, height: 700 },
    openRequestsByReceiver: new Map(),
    pulse: null,
    pulseKey: null,
    stepMs: 800,
    cursorMs: null,
    clockMs: 0,
    playing: false,
    reducedMotion: true,
    feedSettled: true,
  };
}

export function layoutOf(scene: OfficeScene): OfficeLayout {
  const layout = scene.layout();
  if (layout === null) throw new Error("expected a layout");
  return layout;
}

export function seatIdIn(layout: OfficeLayout, agentId: string): string {
  const desk = layout.desks.get(agentId);
  if (desk === undefined) throw new Error(`${agentId} has no desk`);
  return desk.seatId;
}

export function idsOf(agents: ReadonlyArray<OfficeAgentInput>): string[] {
  return agents.map((one) => one.id);
}

/** All that a scene draws, and a margin around it. */
export function wholeOf(scene: OfficeScene): OfficeRect {
  const { height, width } = scene.worldSize();
  return { x: -500, y: -500, width: width + 1000, height: height + 1000 };
}

/** A scene of `view`, and which seats its painter is asked to draw. */
export function sceneDrawing(view: OfficeView) {
  const asked = new Map<string, OfficeDeskState>();
  const scene = new OfficeScene(
    {
      ...view,
      painter: {
        ...view.painter,
        seatProps: (layout, seat, state, lod) => {
          asked.set(seat.seatId, state);
          return view.painter.seatProps(layout, seat, state, lod);
        },
      },
    },
    null,
  );
  /** What the painter is told about each seat that is drawn, close up. */
  const states = (): ReadonlyMap<string, OfficeDeskState> => {
    const world = wholeOf(scene);
    // A seat is only asked about again when its band or its state changes.
    scene.frame(1, world);
    asked.clear();
    scene.frame(2, world);
    return new Map(asked);
  };
  /** Who is at each seat that is drawn, `null` at an empty one. */
  const drawnSeats = (): ReadonlyMap<string, string | null> =>
    new Map(Array.from(states(), ([id, state]) => [id, state.agentId]));
  /** The seats that are drawn saying `reserve`. */
  const lettered = (): ReadonlyArray<string> =>
    [...states()]
      .flatMap(([id, state]) => (state.saysReserve === true ? [id] : []))
      .sort();
  /** The desks drawn with nobody at them, beds and waiting chairs aside. */
  const emptyDesks = (): ReadonlyArray<OfficeSeat> =>
    [...drawnSeats()].flatMap(([id, holder]) => {
      const seat = layoutOf(scene).seats.get(id);
      return holder === null && seat?.civicRoomId === null ? [seat] : [];
    });
  const hoverable = () =>
    scene.frame(2, wholeOf(scene)).hitRegions.map((region) => region.agentId);
  return { scene, states, drawnSeats, hoverable, lettered, emptyDesks };
}

/** Who has a place, who of them is there, and who a message has named. */
export interface Position {
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  /** Known, and only a message ahead names them. */
  readonly ahead: ReadonlyArray<OfficeAgentInput>;
  /** Here, and in no message near enough. */
  readonly quiet: ReadonlyArray<OfficeAgentInput>;
}

/** The input for `position`, held at `cursorMs` or live. */
export function inputAt(
  position: Position,
  cursorMs: number | null,
): OfficeSceneInput {
  const agents = [...position.agents, ...position.ahead];
  const shown = new Set(idsOf(position.agents));
  const quiet = new Set(idsOf(position.quiet));
  const named = new Set(idsOf(agents).filter((id) => !quiet.has(id)));
  return {
    ...inputOf({ ...PICTURE, agents }),
    visibleAgentIds: shown,
    partition: partitionOfficePopulation({
      agents,
      shownAgentIds: shown,
      namedAgentIds: named,
      aheadAgentIds: named,
    }),
    cursorMs,
  };
}

export function here(...agents: ReadonlyArray<OfficeAgentInput>): Position {
  return { agents, ahead: [], quiet: [] };
}

/** A lead under the HQ, with `size - 1` under them. */
export function teamOf(
  lead: string,
  size: number,
  createdAt: number,
): ReadonlyArray<OfficeAgentInput> {
  return [
    agent(lead, "hq", createdAt),
    ...Array.from({ length: size - 1 }, (_unused, index) =>
      agent(`${lead}-${index + 1}`, lead, createdAt + 1 + index),
    ),
  ];
}

/** Agents under the HQ with nobody under them, so in no team. */
export function solos(
  prefix: string,
  count: number,
  createdAt: number,
): ReadonlyArray<OfficeAgentInput> {
  return Array.from({ length: count }, (_unused, index) =>
    agent(`${prefix}${index}`, "hq", createdAt + index),
  );
}

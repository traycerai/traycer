/**
 * Playback and scrub-back: a historical cursor must show the same floor
 * whether it is the FIRST thing the scene ever sees, or reached by scrubbing
 * back from somewhere later. The scene's own doc comment states the
 * invariant this suite pins: "A first sync MATERIALIZES the floor as of the
 * cursor; it does not replay the row the cursor happens to be sitting on."
 */
import {
  positionAt,
  shownFromTheStart,
} from "@/lib/comm-graph/office/__tests__/office-agent-fixtures";
import { busyAgentIds } from "@/lib/comm-graph/office/__tests__/busy-agent-ids";
import { describe, expect, it } from "vitest";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import { layoutOffice } from "@/lib/comm-graph/office/office-layout";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";
import type { OfficeView } from "@/lib/comm-graph/office/views/office-view";
import {
  OFFICE_CHARACTER_WIDTH,
  type OfficeAgentInput,
  type OfficeAgentStatus,
  type OfficeFrame,
  type OfficeLayout,
  type OfficeRect,
  type OfficeSceneInput,
  type OfficeSign,
} from "@/lib/comm-graph/office/office-types";

const APPEARANCE = {
  skin: "#e0b08a",
  hair: "#3a2a1a",
  hairStyle: 0 as const,
  shirt: "#3b6fd6",
  pants: "#22262b",
  accent: "#7fd6ff",
};

function agent(
  overrides: Partial<OfficeAgentInput> & { readonly id: string },
): OfficeAgentInput {
  return {
    name: overrides.id,
    kind: "chat",
    hostId: null,
    archivedAt: null,
    modelTier: "medium",
    harnessId: null,
    model: null,
    parentId: null,
    archived: false,
    createdAt: 0,
    appearance: APPEARANCE,
    ...overrides,
  };
}

function testView(
  plan: (agents: ReadonlyArray<OfficeAgentInput>) => OfficeLayout,
): OfficeView {
  return { ...OFFICE_VIEWS.floor, plan: (input) => plan(input.agents) };
}

const WHOLE_WORLD: OfficeRect = { x: 0, y: 0, width: 4000, height: 4000 };

function frameOf(scene: OfficeScene): OfficeFrame {
  return scene.frame(2, WHOLE_WORLD);
}

/** The plan in force. Every case here syncs first, so `null` is a bug in the case. */
function layoutOf(scene: OfficeScene): OfficeLayout {
  const layout = scene.layout();
  if (layout === null) throw new Error("scene has no layout yet");
  return layout;
}

function sceneInput(
  overrides: Partial<
    OfficeSceneInput & {
      /** The position as a time alone, `null` being live. */
      readonly cursorMs: number | null;
    }
  > & {
    readonly agents: ReadonlyArray<OfficeAgentInput>;
    readonly visibleAgentIds: ReadonlySet<string>;
  },
): OfficeSceneInput {
  const { cursorMs, ...parts } = overrides;
  const position =
    cursorMs === undefined || cursorMs === null ? null : positionAt(cursorMs);
  const shownSince =
    overrides.shownSince ?? shownFromTheStart(overrides.visibleAgentIds);
  const agents = overrides.agents;
  const statusById =
    overrides.statusById ?? new Map<string, OfficeAgentStatus>();
  const recordedAgents = overrides.recordedAgents ?? agents;
  return {
    statusById,
    partition: shownOfficePopulation({
      agents,
      namedAgentIds: busyAgentIds(statusById),
    }),
    activityById: new Map<string, number>(),
    viewport: { width: 1040, height: 700 },
    openRequestsByReceiver: new Map<string, number>(),
    pulse: null,
    pulseKey: null,
    stepMs: 800,
    position,
    clockMs: 0,
    playing: false,
    reducedMotion: false,
    feedSettled: false,
    ...parts,
    shownSince,
    recordedAgents,
  };
}

/** The documented visibility rule for a sign - see office-scene.test.ts's own copy. */
function officeSignVisible(
  sign: OfficeSign,
  visibleAgentIds: ReadonlySet<string>,
): boolean {
  return sign.ownerAgentId === null || visibleAgentIds.has(sign.ownerAgentId);
}

function signAt(
  layout: OfficeLayout,
  kind: OfficeSign["kind"],
  tile: { readonly col: number; readonly row: number },
): OfficeSign | undefined {
  return layout.signs.find(
    (candidate) =>
      candidate.kind === kind &&
      candidate.tile.col === tile.col &&
      candidate.tile.row === tile.row,
  );
}

describe("OfficeScene replay", () => {
  it("gives the same as-of display opening at a historical cursor as reaching it by scrubbing back from live", () => {
    const alpha = agent({ id: "alpha", createdAt: 1 });
    const beta = agent({ id: "beta", createdAt: 2 });
    const family = [alpha, beta];
    const both = new Set(["alpha", "beta"]);

    const opensAtCursor = new OfficeScene(testView(layoutOffice), null);
    opensAtCursor.sync(
      sceneInput({
        agents: family,
        visibleAgentIds: new Set(["alpha"]),
        cursorMs: 5,
      }),
    );

    const reachesFromLive = new OfficeScene(testView(layoutOffice), null);
    reachesFromLive.sync(
      sceneInput({ agents: family, visibleAgentIds: both, cursorMs: null }),
    );
    reachesFromLive.tick(500);
    reachesFromLive.sync(
      sceneInput({
        agents: family,
        visibleAgentIds: new Set(["alpha"]),
        cursorMs: 5,
      }),
    );

    expect(frameOf(reachesFromLive).hitRegions).toEqual(
      frameOf(opensAtCursor).hitRegions,
    );
    expect(frameOf(reachesFromLive).awayAgentIds).toEqual(
      frameOf(opensAtCursor).awayAgentIds,
    );
  });

  it("gives the same as-of display for a cursor that falls mid-scrub as it does opening there directly", () => {
    // A three-row timeline; scrubbing from the END back to the MIDDLE must
    // show exactly what opening fresh at the middle would.
    const alpha = agent({ id: "alpha", createdAt: 1 });
    const beta = agent({ id: "beta", createdAt: 2 });
    const gamma = agent({ id: "gamma", createdAt: 3 });
    const family = [alpha, beta, gamma];
    const midCursorIds = new Set(["alpha", "beta"]);
    const liveIds = new Set(["alpha", "beta", "gamma"]);

    const direct = new OfficeScene(testView(layoutOffice), null);
    direct.sync(
      sceneInput({
        agents: family,
        visibleAgentIds: midCursorIds,
        cursorMs: 200,
      }),
    );

    const scrubbed = new OfficeScene(testView(layoutOffice), null);
    scrubbed.sync(
      sceneInput({ agents: family, visibleAgentIds: liveIds, cursorMs: 300 }),
    );
    scrubbed.tick(1000);
    scrubbed.sync(
      sceneInput({
        agents: family,
        visibleAgentIds: midCursorIds,
        cursorMs: 200,
      }),
    );

    expect(frameOf(scrubbed).hitRegions).toEqual(frameOf(direct).hitRegions);
  });

  it("holds no sign visible for a root that does not exist yet at the cursor, even though the plan already placed it", () => {
    const root = agent({ id: "root", name: "Future Team", createdAt: 1 });
    const child = agent({
      id: "child",
      name: "Future Lead",
      parentId: "root",
      createdAt: 2,
    });
    const family = [root, child];

    const scene = new OfficeScene(testView(layoutOffice), null);
    // Both exist as of the epic, but the cursor is BEFORE either was created:
    // nobody is visible yet, though the plan still ran over the whole set.
    scene.sync(
      sceneInput({
        agents: family,
        visibleAgentIds: new Set<string>(),
        cursorMs: 0,
      }),
    );

    const layout = layoutOf(scene);
    expect(layout.desks.size).toBe(2);
    const room = layout.rooms[0];
    expect(room).toBeDefined();
    const sign = signAt(layout, "room", room.signTile);
    if (sign === undefined)
      throw new Error("expected the plan to place a sign");
    expect(sign.ownerAgentId).toBe("root");

    // The plan holds the sign (a plan fact); nothing at the cursor may show
    // it (a cursor fact) while its owner does not exist there yet.
    expect(officeSignVisible(sign, new Set<string>())).toBe(false);

    // No character exists for either agent at this cursor - no claim, no
    // hit region, nothing away.
    expect(frameOf(scene).hitRegions).toHaveLength(0);
    expect(frameOf(scene).awayAgentIds.size).toBe(0);

    // Scrubbing forward past both creations reveals them and their sign.
    const allIds = new Set(["root", "child"]);
    scene.sync(
      sceneInput({ agents: family, visibleAgentIds: allIds, cursorMs: 900 }),
    );
    expect(officeSignVisible(sign, allIds)).toBe(true);
    expect(frameOf(scene).hitRegions.length).toBeGreaterThan(0);
  });

  /**
   * HOW LONG ALPHA'S WALK OUT OF THE DOOR TAKES on this suite's floor.
   *
   * MEASURED: 120 ticks. The `150` this carried is 20 % over it, which reads
   * like plenty and is the same margin the chess pairing frame had before
   * `CHESS_PAIRING_TICKS` named it - a budget nothing in the case explains,
   * over a walk length nothing in the case pins. A deeper storey (which is
   * exactly what the civic rooms made the Floor) spends it.
   *
   * There is no upper edge: an archived agent that has vanished stays
   * vanished, and the case is green at every budget probed up to 800. So 260
   * is a little over twice the measurement, and the scrub back below is
   * unaffected either way.
   *
   * `office-scene.test.ts` waits for the SAME walk twice more, and the
   * relationship is arithmetic rather than coincidence. Its
   * `CURSOR_ARCHIVAL_WALK_TICKS` case runs `testView(layoutOffice)` with the
   * same alpha/beta pair this one does, and spends 400 ms proving the leaver is
   * on its feet before it starts counting: 400 ms + 116 ticks is 12 000 ms,
   * which is exactly the 120 above. Same floor, same walk, same answer. Its
   * `ARCHIVAL_WALK_OUT_TICKS` is 127 because that describe is
   * `describe.each(OFFICE_VIEW_IDS)` and one budget there has to cover the
   * slowest of six views - a wider scope, not a third floor.
   */
  const ARCHIVAL_WALK_OUT_TICKS = 260;

  it("archives an agent, walks it out and sheets its desk, then reverses all of it on a scrub back across the same cursor", () => {
    const leaver = agent({ id: "alpha", createdAt: 1, archivedAt: 500 });
    const beta = agent({ id: "beta", createdAt: 2 });
    const family = [leaver, beta];
    const both = new Set(["alpha", "beta"]);

    // A CHARACTER hit region, distinguished from the seat's own (which stays
    // hit-testable - a sheeted, empty desk - even once nobody is in it).
    function hasCharacterRegion(frame: OfficeFrame, agentId: string): boolean {
      return frame.hitRegions.some(
        (region) =>
          region.agentId === agentId &&
          region.rect.width === OFFICE_CHARACTER_WIDTH,
      );
    }

    const scene = new OfficeScene(testView(layoutOffice), null);
    scene.sync(
      sceneInput({ agents: family, visibleAgentIds: both, cursorMs: 100 }),
    );
    expect(hasCharacterRegion(frameOf(scene), "alpha")).toBe(true);

    // Cross the archival: alpha walks out and its desk takes the dust sheet.
    scene.sync(
      sceneInput({ agents: family, visibleAgentIds: both, cursorMs: 900 }),
    );
    for (let step = 0; step < ARCHIVAL_WALK_OUT_TICKS; step += 1) {
      scene.tick(100);
    }
    const archived = frameOf(scene);
    expect(hasCharacterRegion(archived, "alpha")).toBe(false);
    const dustSheets = archived.props.filter(
      (drawable) =>
        drawable.kind === "sprite" && drawable.sprite.name === "dust-sheet",
    );
    expect(dustSheets).toHaveLength(1);

    // Scrub back across the same cursor: un-archived, and it walks back in.
    scene.sync(
      sceneInput({ agents: family, visibleAgentIds: both, cursorMs: 100 }),
    );
    for (let step = 0; step < 150; step += 1) scene.tick(100);
    const restored = frameOf(scene);
    expect(hasCharacterRegion(restored, "alpha")).toBe(true);
    expect(restored.awayAgentIds.has("alpha")).toBe(false);
  });
});

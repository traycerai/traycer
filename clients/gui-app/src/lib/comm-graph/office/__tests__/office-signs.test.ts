/**
 * Test projection, level of detail and roster filtering independently of the
 * camera and canvas so integration failures can be isolated.
 */
import { busyAgentIds } from "@/lib/comm-graph/office/__tests__/busy-agent-ids";
import { describe, expect, it } from "vitest";
import { makeTestEpic } from "@/lib/comm-graph/office/office-test-epic";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import { officeLodForZoom } from "@/lib/comm-graph/office/office-lod";
import {
  compareHeat,
  OFFICE_SIGN_FONT_PX,
  OFFICE_SIGN_LETTER_SPACING_EM,
  OFFICE_SIGN_PADDING_X,
  OFFICE_SIGN_PLATE_MAX_CHARS,
  OFFICE_SIREN_FRAME_MS,
  nameTagTextThatFits,
  officeBoardText,
  officeBoardWidthPx,
  officeCivicSignText,
  officeFloorSignsToDraw,
  officePlateTextThatFits,
  officePlateWidthPx,
  officeSignCenterX,
  officeSignLetteredAt,
  officeSignsToDraw,
  type OfficeSignToDraw,
} from "@/lib/comm-graph/office/office-signs";
import {
  OFFICE_TILE,
  type OfficeAgentStatus,
  type OfficeCivicRoom,
  type OfficeCivicTally,
  type OfficeFloor,
  type OfficeLayout,
  type OfficeSign,
  type OfficeSignKind,
  type OfficeViewId,
} from "@/lib/comm-graph/office/office-types";
import {
  OFFICE_VIEW_IDS,
  OFFICE_VIEWS,
  type OfficeProjector,
} from "@/lib/comm-graph/office/views/office-view";

/**
 * Keep the plan's rooms for civic signs but count nobody.
 */
const NO_CIVIC_COUNTS = {
  occupiedByRoom: new Map<string, number>(),
};

const STILL_SIGN_CLOCK = { nowMs: 0, reducedMotion: false };

/**
 * jsdom lacks text shaping. Derive the renderer's advance from its font and
 * tracking. Letter spacing counts toward measured width, giving 0.68em or 6.8px
 * at 10px. Choose rungs by padded pixels, not character counts.
 */
const MONOSPACE_ADVANCE_EM = 0.6;
const CHAR_PX =
  OFFICE_SIGN_FONT_PX * (MONOSPACE_ADVANCE_EM + OFFICE_SIGN_LETTER_SPACING_EM);
const PLATE_PADDING_PX = OFFICE_SIGN_PADDING_X * 2;
function measure(text: string): number {
  return text.length * CHAR_PX + PLATE_PADDING_PX;
}

/** At zoom 1 each tile spans 16px. */
function boardWidthPx(widthTiles: number): number {
  return widthTiles * OFFICE_TILE;
}

/**
 * Reject manufactured initials whether spaced, joined or separated by dots. Use
 * ASCII letters because digits are legal bare totals. Keep digit-prefixed count
 * labels such as 2D, while rejecting isolated letters.
 */
const ALL_SINGLE_LETTERS_SPACED = /^([A-Za-z]( |$))+$/;
const ALL_SINGLE_LETTERS_RUN = /^[A-Za-z]{2,5}$/;
const ISOLATED_LETTER = /(?:^|[^0-9A-Za-z])[A-Za-z](?![A-Za-z])/;

function isAllDotSeparatedSingleLetters(text: string): boolean {
  const parts = text.split(" · ");
  return parts.length > 1 && parts.every((part) => /^[A-Za-z]$/.test(part));
}

/**
 * Return the offending text and rule so failures identify both.
 */
function manufacturedInitialsOffense(text: string): string | null {
  if (ALL_SINGLE_LETTERS_SPACED.test(text)) {
    return `"${text}" is single letters separated by spaces`;
  }
  if (ALL_SINGLE_LETTERS_RUN.test(text)) {
    return `"${text}" is single letters run together`;
  }
  if (isAllDotSeparatedSingleLetters(text)) {
    return `"${text}" is single letters separated by " · "`;
  }
  if (ISOLATED_LETTER.test(text)) {
    return `"${text}" has a letter standing alone with no digit attached`;
  }
  return null;
}

const NAME_LETTER_RUN = /[A-Za-z]{3,}/;

/**
 * Accept a name of at least three letters or a digit from counts or totals.
 */
function unacceptableBoardRungReason(text: string): string | null {
  if (NAME_LETTER_RUN.test(text) || /\d/.test(text)) {
    return null;
  }
  return `"${text}" is neither a name nor a number`;
}

const SHIFTED_PROJECTOR: OfficeProjector = {
  project: (col, row) => ({
    x: 2048 + col * OFFICE_TILE,
    y: row * OFFICE_TILE,
  }),
  bounds: { x: 0, y: 0, width: 4096, height: 4096 },
  seatLift: () => 0,
};

function boardSign(
  overrides: Partial<OfficeSign> & { readonly agentIds: ReadonlyArray<string> },
): OfficeSign {
  return {
    kind: "board",
    tile: { col: 2, row: 2 },
    widthTiles: 2,
    text: "",
    ownerAgentId: null,
    hostId: null,
    civicRoomId: null,
    ...overrides,
  };
}

function emptyFloor(overrides: Partial<OfficeFloor>): OfficeFloor {
  return {
    hostId: null,
    bounds: { col: 0, row: 0, cols: 16, rows: 16 },
    doorTile: { col: 0, row: 0 },
    lobbyTile: { col: 0, row: 1 },
    receptionTile: { col: 0, row: 2 },
    receptionQueueTiles: [],
    queueFacing: "down",
    corridorTiles: [],
    clockTile: { col: 15, row: 0 },
    stairsTile: { col: 4, row: 4 },
    errandSpots: [],
    cafeteria: null,
    gameRoom: null,
    areaSigns: [],
    amenities: [],
    civic: [],
    road: null,
    ...overrides,
  };
}

function realObliqueSigns(viewId: "towers" | "building") {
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
  const names = new Map(
    epic.agents.map((person) => [person.id, `Name ${person.id}`]),
  );
  return { epic, layout, names, statusById };
}

function realBoard(layout: OfficeLayout): OfficeSign {
  const boards = layout.signs.filter((sign) => sign.kind === "board");
  const largest = boards.reduce<OfficeSign | undefined>(
    (current, candidate) =>
      current === undefined ||
      candidate.agentIds.length > current.agentIds.length
        ? candidate
        : current,
    undefined,
  );
  const hq = layout.signs.find((sign) => sign.kind === "hq-board");
  const source =
    largest !== undefined && largest.agentIds.length > 3 ? largest : hq;
  if (source === undefined) throw new Error("expected a real board roster");
  return { ...source, kind: "board", ownerAgentId: null, widthTiles: 6 };
}

describe("officeSignsToDraw - F5 projected anchor", () => {
  it("puts a sign's anchor through the projector, not raw tile math", () => {
    const sign = boardSign({ agentIds: [] });
    const drawn = officeSignsToDraw({
      floors: [],
      civicTally: NO_CIVIC_COUNTS,
      clock: STILL_SIGN_CLOCK,
      signs: [sign],
      visibleAgentIds: new Set(),
      statusById: new Map(),
      nameById: new Map(),
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector: SHIFTED_PROJECTOR,
      lod: 1,
    });
    expect(drawn).toHaveLength(1);
    const [resolved] = drawn;
    expect(resolved.anchor).toEqual({ x: 2080, y: 32 });
    // The center lies one tile to the right of the projected anchor.
    expect(officeSignCenterX(resolved)).toBe(2096);
  });
});

describe("officeSignsToDraw / officeFloorSignsToDraw - F10 LOD-0 gate", () => {
  it("draws no signs at all at LOD 0", () => {
    const sign = boardSign({ agentIds: [] });
    const resolved = officeSignsToDraw({
      floors: [],
      civicTally: NO_CIVIC_COUNTS,
      clock: STILL_SIGN_CLOCK,
      signs: [sign],
      visibleAgentIds: new Set(),
      statusById: new Map(),
      nameById: new Map(),
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector: SHIFTED_PROJECTOR,
      lod: 0,
    });
    expect(resolved).toEqual([]);
  });

  it("draws no host/floor labels at LOD 0, even with two host floors", () => {
    const floors = [
      emptyFloor({ hostId: "host-a" }),
      emptyFloor({ hostId: "host-b" }),
    ];
    const hostNameById = new Map([
      ["host-a", "Host A"],
      ["host-b", "Host B"],
    ]);
    const atOverview = officeFloorSignsToDraw({
      floors,
      hostNameById,
      projector: SHIFTED_PROJECTOR,
      lod: 0,
    });
    expect(atOverview).toEqual([]);

    // The LOD 1 control rules out empty input.
    const atOffice = officeFloorSignsToDraw({
      floors,
      hostNameById,
      projector: SHIFTED_PROJECTOR,
      lod: 1,
    });
    expect(atOffice).toHaveLength(2);
  });
});

describe("officeBoardText - F11 roster filtering and width", () => {
  it("excludes a roster member that does not exist yet at the cursor, rather than counting it idle", () => {
    const sign = boardSign({
      agentIds: ["visible-owner", "future-member"],
      widthTiles: 6,
    });
    const statusById = new Map<string, OfficeAgentStatus>([
      ["visible-owner", "working"],
    ]);
    const text = officeBoardText({
      sign,
      statusById,
      visibleAgentIds: new Set(["visible-owner"]),
      nameById: new Map(),
      available: boardWidthPx(6),
      measure,
    });
    // Exclude invisible agents instead of counting them as idle. Six tiles
    // fit the abbreviations but are too narrow for the full wording.
    expect(text).toBe("1D · 0W · 0I");
  });

  it("fixup 7: agrees with an ordinary board's counts at the board's own eight tiles, and only differs once a name rung fits", () => {
    // One-word names give identical written and first names. Neither fits
    // 128px, so HQ and ordinary boards must agree on the counts.
    const sign = boardSign({
      kind: "hq-board",
      agentIds: ["a", "b", "c", "d", "e"],
      widthTiles: 8,
    });
    const statusById = new Map<string, OfficeAgentStatus>([
      ["a", "attention"],
      ["b", "working"],
      ["c", "idle"],
      ["d", "idle"],
      ["e", "idle"],
    ]);
    const nameById = new Map([
      ["a", "Alpha"],
      ["b", "Beta"],
      ["c", "Gamma"],
      ["d", "Delta"],
      ["e", "Epsilon"],
    ]);
    const visibleAgentIds = new Set(["a", "b", "c", "d", "e"]);
    const writtenNamesJoined = "Alpha · Beta · Gamma · Delta · Epsilon";

    const ordinaryAtEight = officeBoardText({
      sign: { ...sign, kind: "board" },
      statusById,
      visibleAgentIds,
      nameById,
      available: boardWidthPx(8),
      measure,
    });
    const hqAtEight = officeBoardText({
      sign,
      statusById,
      visibleAgentIds,
      nameById,
      available: boardWidthPx(8),
      measure,
    });
    expect(hqAtEight).toBe("1D · 1W · 3I");
    expect(hqAtEight).toBe(ordinaryAtEight);
    expect(measure(writtenNamesJoined)).toBeGreaterThan(boardWidthPx(8));

    // Only HQ boards use names when the measured width permits.
    const wideTiles = Math.ceil(measure(writtenNamesJoined) / OFFICE_TILE);
    const ordinaryAtWide = officeBoardText({
      sign: { ...sign, kind: "board", widthTiles: wideTiles },
      statusById,
      visibleAgentIds,
      nameById,
      available: boardWidthPx(wideTiles),
      measure,
    });
    const hqAtWide = officeBoardText({
      sign: { ...sign, widthTiles: wideTiles },
      statusById,
      visibleAgentIds,
      nameById,
      available: boardWidthPx(wideTiles),
      measure,
    });
    expect(hqAtWide).toBe(writtenNamesJoined);
    expect(ordinaryAtWide).not.toBe(hqAtWide);
  });
});

describe("officeBoardText - F11 five HQ names, laid out to the board", () => {
  const ROSTER = ["a", "b", "c", "d", "e", "f"];
  const STATUS_BY_ID = new Map<string, OfficeAgentStatus>([
    ["a", "attention"],
    ["b", "failure"],
    ["c", "working"],
    ["d", "awaiting"],
    ["e", "background"],
    ["f", "idle"],
  ]);
  const NAME_BY_ID = new Map([
    ["a", "Alpha Build"],
    ["b", "Beta Queue"],
    ["c", "Gamma Store"],
    ["d", "Delta Auth"],
    ["e", "Epsilon Docs"],
    ["f", "Zeta Idle"],
  ]);

  it("fixup 7: names all five hottest agents once the first-names rung fits, never dropping the fifth", () => {
    // Size the board for all five first names.
    const firstNamesJoined = "Alpha · Beta · Gamma · Delta · Epsilon";
    const wideTiles = Math.ceil(measure(firstNamesJoined) / OFFICE_TILE);
    const sign = boardSign({
      kind: "hq-board",
      agentIds: ROSTER,
      widthTiles: wideTiles,
    });
    const available = boardWidthPx(wideTiles);
    const text = officeBoardText({
      sign,
      statusById: STATUS_BY_ID,
      visibleAgentIds: new Set(ROSTER),
      nameById: NAME_BY_ID,
      available,
      measure,
    });

    expect(text).toBe(firstNamesJoined);
    expect(measure(text)).toBeLessThanOrEqual(available);
  });

  it("spells the names out when the board is wide enough for them", () => {
    const sign = boardSign({
      kind: "hq-board",
      agentIds: ROSTER,
      widthTiles: 48,
    });
    const text = officeBoardText({
      sign,
      statusById: STATUS_BY_ID,
      visibleAgentIds: new Set(ROSTER),
      nameById: NAME_BY_ID,
      available: boardWidthPx(48),
      measure,
    });
    expect(text).toBe(
      "Alpha Build · Beta Queue · Gamma Store · Delta Auth · Epsilon Docs",
    );
  });

  it("steps a six-tile count board down to a rung that fits its ninety-six pixels", () => {
    const sign = boardSign({ agentIds: ROSTER, widthTiles: 6 });
    const available = boardWidthPx(6);
    const text = officeBoardText({
      sign,
      statusById: STATUS_BY_ID,
      visibleAgentIds: new Set(ROSTER),
      nameById: NAME_BY_ID,
      available,
      measure,
    });

    expect(available).toBe(96);
    expect(measure(text)).toBeLessThanOrEqual(available);
    expect(measure("2 doing · 3 waiting · 1 idle")).toBeGreaterThan(available);
    expect(text).toBe("2D · 3W · 1I");
  });
});

for (const viewId of ["towers", "building"] as const) {
  describe(`${viewId} real board resolver regressions`, () => {
    it("draws no real sign text at overview lod", () => {
      const { epic, layout, names, statusById } = realObliqueSigns(viewId);
      expect(
        officeSignsToDraw({
          floors: layout.floors,
          civicTally: NO_CIVIC_COUNTS,
          clock: STILL_SIGN_CLOCK,
          signs: layout.signs,
          visibleAgentIds: new Set(epic.agents.map((person) => person.id)),
          statusById,
          nameById: names,
          hostNameById: new Map(),
          zoom: 1,
          measure,
          projector: OFFICE_VIEWS[viewId].painter.projector(layout),
          lod: 0,
        }),
      ).toEqual([]);
    });

    it("filters a real board roster at the cursor", () => {
      const { epic, layout, names, statusById } = realObliqueSigns(viewId);
      const board = realBoard(layout);
      const hidden = board.agentIds.at(-1);
      if (hidden === undefined) throw new Error("expected a board roster");
      const visibleAgentIds = new Set(epic.agents.map((person) => person.id));
      visibleAgentIds.delete(hidden);
      const statuses = new Map(statusById);
      for (const agentId of board.agentIds) statuses.set(agentId, "working");
      statuses.set(hidden, "idle");
      const drawn = officeSignsToDraw({
        floors: layout.floors,
        civicTally: NO_CIVIC_COUNTS,
        clock: STILL_SIGN_CLOCK,
        signs: [{ ...board, widthTiles: 6 }],
        visibleAgentIds,
        statusById: statuses,
        nameById: names,
        hostNameById: new Map(),
        zoom: 1,
        measure,
        projector: OFFICE_VIEWS[viewId].painter.projector(layout),
        lod: 1,
      });
      expect(drawn).toHaveLength(1);
      const counted = board.agentIds.length - 1;
      // Exclude the hidden member from the idle count.
      expect(drawn[0].text).toBe(`${counted}D · 0W · 0I`);
      // Show that the longer wording exceeds six tiles.
      const available = boardWidthPx(6);
      expect(measure(drawn[0].text)).toBeLessThanOrEqual(available);
      expect(measure(`${counted} doing · 0 waiting · 0 idle`)).toBeGreaterThan(
        available,
      );
    });

    it("uses the width ladder for a real board instead of truncating its summary", () => {
      const { epic, layout, names, statusById } = realObliqueSigns(viewId);
      const board = realBoard(layout);
      const statuses = new Map(statusById);
      const visibleAgentIds = new Set(epic.agents.map((person) => person.id));
      const roster = board.agentIds;
      const statusCycle: ReadonlyArray<OfficeAgentStatus> = [
        "working",
        "attention",
        "idle",
        "archived",
      ];
      for (let index = 0; index < roster.length; index += 1) {
        const agentId = roster[index];
        statuses.set(agentId, statusCycle[index % statusCycle.length]);
      }
      const counts = { doing: 0, waiting: 0, idle: 0, archived: 0 };
      for (const agentId of roster) {
        const status = statuses.get(agentId) ?? "idle";
        if (status === "working" || status === "background") counts.doing += 1;
        else if (status === "archived") counts.archived += 1;
        else if (status === "idle") counts.idle += 1;
        else counts.waiting += 1;
      }
      const full = `${counts.doing} doing · ${counts.waiting} waiting · ${counts.idle} idle · ${counts.archived} archived`;
      const short = `${counts.doing}D · ${counts.waiting}W · ${counts.idle}I · ${counts.archived}A`;
      const compact = `${counts.doing}D ${counts.waiting}W ${counts.idle}I ${counts.archived}A`;
      // Derive tile widths from the real roster so they follow plan changes.
      const tilesFor = (text: string): number =>
        Math.ceil(measure(text) / OFFICE_TILE);
      const drawn = officeSignsToDraw({
        floors: layout.floors,
        civicTally: NO_CIVIC_COUNTS,
        clock: STILL_SIGN_CLOCK,
        signs: [
          { ...board, widthTiles: tilesFor(full) },
          { ...board, widthTiles: tilesFor(short) },
          { ...board, widthTiles: tilesFor(compact) },
        ],
        visibleAgentIds,
        statusById: statuses,
        nameById: names,
        hostNameById: new Map(),
        zoom: 1,
        measure,
        projector: OFFICE_VIEWS[viewId].painter.projector(layout),
        lod: 1,
      });
      expect(drawn).toHaveLength(3);
      expect(drawn[0].text).toBe(full);
      expect(drawn[1].text).toBe(short);
      expect(drawn[2].text).toBe(compact);
      // Verify each narrower width excludes the previous rung.
      const widths = [full, short, compact].map((text) =>
        boardWidthPx(tilesFor(text)),
      );
      expect(measure(full)).toBeLessThanOrEqual(widths[0]);
      expect(measure(short)).toBeLessThanOrEqual(widths[1]);
      expect(measure(full)).toBeGreaterThan(widths[1]);
      expect(measure(compact)).toBeLessThanOrEqual(widths[2]);
      expect(measure(short)).toBeGreaterThan(widths[2]);
    });

    it("fixup 7: counts a real HQ board at its own pixels, and ranks the five hottest by name once a name rung fits", () => {
      const { epic, layout, names, statusById } = realObliqueSigns(viewId);
      const hq = layout.signs.find((sign) => sign.kind === "hq-board");
      if (hq === undefined) throw new Error("expected a real HQ board");
      const hottest = hq.agentIds.slice(0, 5);
      if (hottest.length !== 5) throw new Error("expected five HQ candidates");
      const statuses = new Map(statusById);
      const hqNames = new Map(names);
      for (const agentId of hq.agentIds) statuses.set(agentId, "idle");
      // Reverse heat order so neither roster nor id order suffices.
      const heat: ReadonlyArray<OfficeAgentStatus> = [
        "background",
        "awaiting",
        "working",
        "failure",
        "attention",
      ];
      // Even the first names must exceed this board's own width.
      const written: ReadonlyArray<string> = [
        "Lena Fischer",
        "Omar Haddad",
        "Ines Duarte",
        "Marcus Webb",
        "Priya Raman",
      ];
      for (let index = 0; index < hottest.length; index += 1) {
        statuses.set(hottest[index], heat[index]);
        hqNames.set(hottest[index], written[index]);
      }
      const visibleAgentIds = new Set(epic.agents.map((person) => person.id));
      // Use the real plan width to avoid sizing the board to the answer.
      const available = boardWidthPx(hq.widthTiles);
      const drawnAtOwnWidth = officeSignsToDraw({
        floors: layout.floors,
        civicTally: NO_CIVIC_COUNTS,
        clock: STILL_SIGN_CLOCK,
        signs: [hq],
        visibleAgentIds,
        statusById: statuses,
        nameById: hqNames,
        hostNameById: new Map(),
        zoom: 1,
        measure,
        projector: OFFICE_VIEWS[viewId].painter.projector(layout),
        lod: 1,
      });
      expect(drawnAtOwnWidth).toHaveLength(1);
      expect(drawnAtOwnWidth[0].text).toMatch(/\d/);
      expect(manufacturedInitialsOffense(drawnAtOwnWidth[0].text)).toBeNull();
      expect(measure(drawnAtOwnWidth[0].text)).toBeLessThanOrEqual(available);
      const firstNamesJoined = "Priya · Marcus · Ines · Omar · Lena";
      expect(measure(firstNamesJoined)).toBeGreaterThan(available);

      const wideTiles = Math.ceil(measure(firstNamesJoined) / OFFICE_TILE);
      const drawnWide = officeSignsToDraw({
        floors: layout.floors,
        civicTally: NO_CIVIC_COUNTS,
        clock: STILL_SIGN_CLOCK,
        signs: [{ ...hq, widthTiles: wideTiles }],
        visibleAgentIds,
        statusById: statuses,
        nameById: hqNames,
        hostNameById: new Map(),
        zoom: 1,
        measure,
        projector: OFFICE_VIEWS[viewId].painter.projector(layout),
        lod: 1,
      });
      expect(drawnWide).toHaveLength(1);
      expect(drawnWide[0].text).toBe(firstNamesJoined);
    });
  });
}

for (const viewId of ["towers", "building"] as const) {
  it(`${viewId} preserves ownerless aggregate text through the real resolver, and re-letters an owned plate from its CURRENT name`, () => {
    const { epic, layout, names, statusById } = realObliqueSigns(viewId);
    const aggregate = layout.signs.filter(
      (sign) => sign.text === "Solo desks" || sign.text.startsWith("Bullpen ·"),
    );
    expect(aggregate.length).toBeGreaterThan(0);
    const owner = layout.signs.find(
      (sign) => sign.kind === "plate" && sign.ownerAgentId !== null,
    );
    if (owner === undefined || owner.ownerAgentId === null) {
      throw new Error("expected an owned real plate");
    }
    const renamed = new Map(names).set(owner.ownerAgentId, "Renamed owner");
    const drawn = officeSignsToDraw({
      floors: layout.floors,
      civicTally: NO_CIVIC_COUNTS,
      clock: STILL_SIGN_CLOCK,
      signs: [...aggregate, owner],
      visibleAgentIds: new Set(epic.agents.map((person) => person.id)),
      statusById,
      nameById: renamed,
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector: OFFICE_VIEWS[viewId].painter.projector(layout),
      // Ownerless plates are lettered at LOD 2.
      lod: 2,
    });
    expect(drawn).toHaveLength(aggregate.length + 1);
    // Ownerless plates use their own ladder. Keep the bullpen count when its
    // full description no longer fits.
    for (const sign of aggregate) {
      const resolved = drawn.find((entry) => entry.sign === sign);
      if (resolved === undefined) throw new Error("expected aggregate sign");
      expect(resolved.sign.ownerAgentId).toBeNull();
      if (viewId === "towers") {
        expect(resolved.text).toBe("Solo desks");
      } else {
        expect(sign.text.startsWith("Bullpen · ")).toBe(true);
        expect(sign.text.endsWith(" live solos")).toBe(true);
        expect(resolved.text).toBe(sign.text.replace(" live solos", ""));
      }
    }
    // At two tiles only initials fit. Ro identifies the owner at the cursor
    // because the plan's name has different initials.
    const resolvedOwner = drawn.find((entry) => entry.sign === owner);
    if (resolvedOwner === undefined) throw new Error("expected owned plate");
    expect(owner.widthTiles).toBe(2);
    expect(owner.text).not.toBe("Renamed owner");
    expect(resolvedOwner.text).toBe("Ro");
  });
}

describe("officeBoardText - fixup 3 F11 the ladder never overflows its board", () => {
  const FIVE = ["a", "b", "c", "d", "e"];
  const visible = new Set(FIVE);

  /**
   * Single-word names cannot shrink on the first-name rung.
   */
  it("fixup 7: counts rather than lettering initials when five single-word names don't fit an eight-tile board", () => {
    const sign = boardSign({
      kind: "hq-board",
      agentIds: FIVE,
      widthTiles: 8,
    });
    const statusById = new Map<string, OfficeAgentStatus>([
      ["a", "attention"],
      ["b", "failure"],
      ["c", "working"],
      ["d", "awaiting"],
      ["e", "background"],
    ]);
    const nameById = new Map([
      ["a", "Alpha"],
      ["b", "Beta"],
      ["c", "Gamma"],
      ["d", "Delta"],
      ["e", "Epsilon"],
    ]);
    const available = boardWidthPx(8);
    const text = officeBoardText({
      sign,
      statusById,
      visibleAgentIds: visible,
      nameById,
      available,
      measure,
    });
    // Neither name rung fits in 128px. Count c and e as doing, a, b and d as
    // waiting.
    expect(text).toBe("2D · 3W · 0I");
    expect(measure(text)).toBeLessThanOrEqual(available);
    expect(measure("Alpha · Beta · Gamma · Delta · Epsilon")).toBeGreaterThan(
      available,
    );
  });

  /**
   * Zoom 0.7 is the inclusive lower boundary of LOD 1.
   */
  it("steps a six-tile count board below its last rung at the 0.7 zoom boundary", () => {
    const sign = boardSign({
      kind: "board",
      agentIds: ["a", "b", "c", "d"],
      widthTiles: 6,
    });
    const statusById = new Map<string, OfficeAgentStatus>([
      ["a", "working"],
      ["b", "attention"],
      ["c", "idle"],
      ["d", "archived"],
    ]);
    const available = boardWidthPx(6) * 0.7;
    const text = officeBoardText({
      sign,
      statusById,
      visibleAgentIds: new Set(["a", "b", "c", "d"]),
      nameById: new Map(),
      available,
      measure,
    });
    // Separator-free, and every one of the four numbers still said: a letter
    // after each count is what lets the separators go without ambiguity.
    expect(text).toBe("1D1W1I1A");
    expect(measure(text)).toBeLessThanOrEqual(available);
    expect(measure("1D 1W 1I 1A")).toBeGreaterThan(available);
  });

  it("fixup 7: steps a five-name HQ board to its counts rung at the 0.7 zoom boundary", () => {
    const sign = boardSign({
      kind: "hq-board",
      agentIds: FIVE,
      widthTiles: 8,
    });
    const statusById = new Map<string, OfficeAgentStatus>([
      ["a", "attention"],
      ["b", "failure"],
      ["c", "working"],
      ["d", "awaiting"],
      ["e", "background"],
    ]);
    const nameById = new Map([
      ["a", "Priya Raman"],
      ["b", "Marcus Webb"],
      ["c", "Ines Duarte"],
      ["d", "Omar Haddad"],
      ["e", "Lena Fischer"],
    ]);
    const available = boardWidthPx(8) * 0.7;
    const text = officeBoardText({
      sign,
      statusById,
      visibleAgentIds: visible,
      nameById,
      available,
      measure,
    });
    // At 89.6px even the first names overflow. Use counts.
    expect(text).toBe("2D · 3W · 0I");
    expect(measure(text)).toBeLessThanOrEqual(available);
    expect(measure("Priya · Marcus · Ines · Omar · Lena")).toBeGreaterThan(
      available,
    );
  });

  /**
   * Exercise the narrowest board at the lowest LOD 1 zoom.
   */
  it("fits the narrowest board at the lowest zoom, whatever the roster", () => {
    const sign = boardSign({
      kind: "hq-board",
      agentIds: FIVE,
      widthTiles: 2,
    });
    const statusById = new Map<string, OfficeAgentStatus>(
      FIVE.map((id) => [id, "working"] as const),
    );
    const nameById = new Map(
      FIVE.map((id) => [id, "Bartholomew Fitzwilliam"] as const),
    );
    const available = boardWidthPx(2) * 0.7;
    const text = officeBoardText({
      sign,
      statusById,
      visibleAgentIds: visible,
      nameById,
      available,
      measure,
    });
    // Two tiles at 0.7 give 22.4px including padding.
    expect(measure(text)).toBeLessThanOrEqual(available);
    expect(text.length).toBeLessThanOrEqual(2);
  });
});

/**
 * Below first names, HQ falls back to the ordinary board's roster counts.
 */
describe("officeBoardText - fixup 7: the HQ board never letters manufactured initials", () => {
  const ROSTER = ["a", "b", "c", "d", "e", "f"];
  const STATUS_BY_ID = new Map<string, OfficeAgentStatus>([
    ["a", "attention"],
    ["b", "failure"],
    ["c", "working"],
    ["d", "awaiting"],
    ["e", "background"],
    ["f", "idle"],
  ]);
  const NAME_BY_ID = new Map([
    ["a", "Alpha Build"],
    ["b", "Beta Queue"],
    ["c", "Gamma Store"],
    ["d", "Delta Auth"],
    ["e", "Epsilon Docs"],
    ["f", "Zeta Idle"],
  ]);
  const visible = new Set(ROSTER);

  /**
   * Sweep down from written names through every transition to counts.
   */
  it("never emits a manufactured-initials rung, at any width from the written names down to zero", () => {
    const sign = boardSign({
      kind: "hq-board",
      agentIds: ROSTER,
      widthTiles: 8,
    });
    const writtenNamesJoined =
      "Alpha Build · Beta Queue · Gamma Store · Delta Auth · Epsilon Docs";
    const widestPx = measure(writtenNamesJoined);
    const seen = new Set<string>();
    // Collect offending readings with their widths for diagnosis.
    const offenders: string[] = [];
    for (let available = widestPx; available >= 0; available -= 4) {
      const text = officeBoardText({
        sign,
        statusById: STATUS_BY_ID,
        visibleAgentIds: visible,
        nameById: NAME_BY_ID,
        available,
        measure,
      });
      seen.add(text);
      const reason =
        manufacturedInitialsOffense(text) ?? unacceptableBoardRungReason(text);
      if (reason !== null)
        offenders.push(`at ${available}px available: ${reason}`);
    }
    expect(offenders).toEqual([]);
    // Require a transition between names and counts.
    expect(seen.size).toBeGreaterThan(1);
    expect([...seen].some((text) => NAME_LETTER_RUN.test(text))).toBe(true);
    expect([...seen].some((text) => /\d/.test(text))).toBe(true);
  });

  /**
   * Even five copies of the short first name Name overflow this board at 0.92.
   */
  it("never letters initials on the real 309 Building's HQ board at Office zoom, and its first-names rung genuinely doesn't fit", () => {
    const { epic, layout, names, statusById } = realObliqueSigns("building");
    const hq = layout.signs.find((sign) => sign.kind === "hq-board");
    if (hq === undefined) throw new Error("expected a real HQ board");
    const drawn = officeSignsToDraw({
      floors: layout.floors,
      civicTally: NO_CIVIC_COUNTS,
      clock: STILL_SIGN_CLOCK,
      signs: [hq],
      visibleAgentIds: new Set(epic.agents.map((person) => person.id)),
      statusById,
      nameById: names,
      hostNameById: new Map(),
      projector: OFFICE_VIEWS.building.painter.projector(layout),
      lod: 1,
      zoom: 0.92,
      measure,
    });
    expect(drawn).toHaveLength(1);
    const text = drawn[0].text;
    // A digit identifies counts here. Match directly to report the text.
    expect(text).toMatch(/\d/);
    expect(manufacturedInitialsOffense(text)).toBeNull();

    // Verify that first names really do overflow.
    const firstNamesJoined = "Name · Name · Name · Name · Name";
    const available = officeBoardWidthPx(hq, 0.92);
    expect(measure(firstNamesJoined)).toBeGreaterThan(available);
  });

  /**
   * The sixth agent is never named but must count toward the roster.
   */
  it("counts the whole roster, not just the five agents it names", () => {
    const sign = boardSign({
      kind: "hq-board",
      agentIds: ROSTER,
      widthTiles: 8,
    });
    const available = boardWidthPx(8);
    const text = officeBoardText({
      sign,
      statusById: STATUS_BY_ID,
      visibleAgentIds: visible,
      nameById: NAME_BY_ID,
      available,
      measure,
    });
    // Only f contributes to the idle count.
    expect(text).toBe("2D · 3W · 1I");
    expect(measure(text)).toBeLessThanOrEqual(available);
  });

  /**
   * Include unnamed roster members in the bare total too.
   */
  it("the bare-total tail says the roster's total, not the number of names", () => {
    const sign = boardSign({
      kind: "hq-board",
      agentIds: ROSTER,
      widthTiles: 8,
    });
    // Narrow enough that only the bare total fits - the run-together counts
    // rung "2D3W1I" measures 48.8px and a lone digit measures 14.8px, so
    // 20px sits between the two.
    const available = 20;
    const text = officeBoardText({
      sign,
      statusById: STATUS_BY_ID,
      visibleAgentIds: visible,
      nameById: NAME_BY_ID,
      available,
      measure,
    });
    expect(text).toBe("6");
    expect(measure(text)).toBeLessThanOrEqual(available);
    expect(measure("2D3W1I")).toBeGreaterThan(available);
  });
});

/**
 * Filter unnamed agents before taking the five hottest names.
 */
describe("officeBoardText - CR2 an unnamed agent in the top five does not cost the board a name", () => {
  /**
   * Distinct heats avoid ties. Third-ranked c is unnamed, promoting sixth-
   * ranked f.
   */
  const ROSTER = ["a", "b", "c", "d", "e", "f"];
  const STATUS_BY_ID = new Map<string, OfficeAgentStatus>([
    ["a", "attention"],
    ["b", "failure"],
    ["c", "working"],
    ["d", "awaiting"],
    ["e", "background"],
    ["f", "idle"],
  ]);
  const NAME_BY_ID = new Map([
    ["a", "Alpha One"],
    ["b", "Beta Two"],
    ["d", "Delta Four"],
    ["e", "Epsilon Five"],
    ["f", "Zeta Six"],
  ]);

  it("promotes the sixth-hottest NAMED agent into the slot the unnamed fifth leaves open", () => {
    const sign = boardSign({
      kind: "hq-board",
      agentIds: ROSTER,
      // Allow full names to isolate ranking.
      widthTiles: 48,
    });
    const text = officeBoardText({
      sign,
      statusById: STATUS_BY_ID,
      visibleAgentIds: new Set(ROSTER),
      nameById: NAME_BY_ID,
      available: boardWidthPx(48),
      measure,
    });

    expect(text.split(" · ")).toHaveLength(5);
    expect(text).toContain("Zeta Six");
  });
});

describe("compareHeat - the comparator contract", () => {
  const statusById = new Map<string, OfficeAgentStatus>([
    ["a", "attention"],
    ["b", "idle"],
  ]);

  /**
   * Test comparator reflexivity directly because rendered text can hide
   * inconsistent ordering of duplicate ids.
   */
  it("answers zero for an id compared with itself", () => {
    expect(compareHeat("a", "a", statusById)).toBe(0);
    expect(compareHeat("b", "b", statusById)).toBe(0);
  });

  it("still orders hotter first and breaks remaining ties by id", () => {
    expect(compareHeat("a", "b", statusById)).toBeLessThan(0);
    expect(compareHeat("b", "a", statusById)).toBeGreaterThan(0);
    const tied = new Map<string, OfficeAgentStatus>([
      ["x", "idle"],
      ["y", "idle"],
    ]);
    expect(compareHeat("x", "y", tied)).toBeLessThan(0);
    expect(compareHeat("y", "x", tied)).toBeGreaterThan(0);
  });
});

/**
 * Group by host. Stacked floors share one name at the foot of the building. A
 * host with just one floor keeps the floor label when peers are present.
 */
describe("officeFloorSignsToDraw - fixup 6 rule 1: one host label per building, not per storey", () => {
  it("draws none of the old per-storey labels on a real two-host Towers or Building - the name lives on the foot sign instead", () => {
    for (const viewId of ["towers", "building"] as const) {
      const epic = makeTestEpic("two-hosts", 400, 1);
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
      // Require a real stack so the test can detect repeated labels.
      expect(layout.floors.length).toBeGreaterThan(20);
      const hostNameById = new Map([
        ["host-a", "Host A"],
        ["host-b", "Host B"],
      ]);
      const floorSigns = officeFloorSignsToDraw({
        floors: layout.floors,
        hostNameById,
        projector: OFFICE_VIEWS[viewId].painter.projector(layout),
        lod: 1,
      });
      expect(floorSigns).toEqual([]);
      // Both hosts still need their names at the foot of the building.
      const hostSigns = layout.signs.filter((sign) => sign.kind === "host");
      expect(hostSigns).toHaveLength(2);
      const drawnHostSigns = officeSignsToDraw({
        floors: layout.floors,
        civicTally: NO_CIVIC_COUNTS,
        clock: STILL_SIGN_CLOCK,
        signs: hostSigns,
        visibleAgentIds: new Set(epic.agents.map((agent) => agent.id)),
        statusById,
        nameById: new Map(),
        hostNameById,
        zoom: 1,
        measure,
        projector: OFFICE_VIEWS[viewId].painter.projector(layout),
        lod: 1,
      });
      expect(drawnHostSigns.map((entry) => entry.text).sort()).toEqual([
        "Host A",
        "Host B",
      ]);
    }
  });

  it("still labels each host once on a view that never stacks a host's floors, in a pure two-floor fixture", () => {
    // Isolate single-floor hosts from packer geometry.
    const floors = [
      emptyFloor({ hostId: "host-a" }),
      emptyFloor({ hostId: "host-b" }),
    ];
    const hostNameById = new Map([
      ["host-a", "Host A"],
      ["host-b", "Host B"],
    ]);
    const signs = officeFloorSignsToDraw({
      floors,
      hostNameById,
      projector: SHIFTED_PROJECTOR,
      lod: 1,
    });
    expect(signs).toHaveLength(2);
    expect(signs.map((sign) => sign.text).sort()).toEqual(["Host A", "Host B"]);
  });

  it("still labels each host once on a real Floor plan with two hosts", () => {
    const epic = makeTestEpic("two-hosts", 40, 1);
    const statusById = new Map(epic.statusById);
    const partition = shownOfficePopulation({
      agents: epic.agents,
      namedAgentIds: busyAgentIds(statusById),
    });
    const layout = OFFICE_VIEWS.floor.plan({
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
    // The Floor view uses one floor per host.
    expect(layout.floors).toHaveLength(2);
    const hostNameById = new Map([
      ["host-a", "Host A"],
      ["host-b", "Host B"],
    ]);
    const signs = officeFloorSignsToDraw({
      floors: layout.floors,
      hostNameById,
      projector: OFFICE_VIEWS.floor.painter.projector(layout),
      lod: 1,
    });
    expect(signs).toHaveLength(2);
    expect(signs.map((sign) => sign.text).sort()).toEqual(["Host A", "Host B"]);
  });
});

/**
 * The renderer adds any ellipsis, so test resolver fit against both the
 * character budget and the plate's pixel width to protect the count.
 */
describe("officeSignsToDraw - fixup 6 rule 3: bullpen and solo plates come down rungs, never mid-word", () => {
  it("keeps the count and drops only ` live solos` on real wide bullpen plates, within both the character budget and the pod's own pixels", () => {
    for (const { shape, count } of [
      { shape: "two-hosts", count: 400 },
      { shape: "many-roots", count: 1000 },
    ] as const) {
      const epic = makeTestEpic(shape, count, 1);
      const statusById = new Map(epic.statusById);
      const partition = shownOfficePopulation({
        agents: epic.agents,
        namedAgentIds: busyAgentIds(statusById),
      });
      const layout = OFFICE_VIEWS.building.plan({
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
      const wideBullpens = layout.signs.filter(
        (sign) =>
          sign.kind === "plate" &&
          sign.text.startsWith("Bullpen · ") &&
          sign.text.endsWith(" live solos") &&
          // The pod's team board reserves one of its eighteen tiles.
          sign.widthTiles === 17,
      );
      expect(wideBullpens.length).toBeGreaterThan(0);
      const names = new Map(epic.agents.map((agent) => [agent.id, agent.name]));
      const visibleAgentIds = new Set(epic.agents.map((agent) => agent.id));
      const drawn = officeSignsToDraw({
        floors: layout.floors,
        civicTally: NO_CIVIC_COUNTS,
        clock: STILL_SIGN_CLOCK,
        signs: wideBullpens,
        visibleAgentIds,
        statusById,
        nameById: names,
        hostNameById: new Map(),
        zoom: 1,
        measure,
        projector: OFFICE_VIEWS.building.painter.projector(layout),
        // Ownerless bullpen plates need close-up detail.
        lod: 2,
      });
      expect(drawn).toHaveLength(wideBullpens.length);
      for (const entry of drawn) {
        // The plan text must exceed the renderer's character budget.
        expect(entry.sign.text.length).toBeGreaterThan(
          OFFICE_SIGN_PLATE_MAX_CHARS,
        );
        expect(entry.text).toBe(entry.sign.text.replace(" live solos", ""));
        expect(entry.text.length).toBeLessThanOrEqual(
          OFFICE_SIGN_PLATE_MAX_CHARS,
        );
        expect(measure(entry.text)).toBeLessThanOrEqual(
          entry.sign.widthTiles * OFFICE_TILE,
        );
      }
    }
  });

  it("falls all the way to `BP` on a bullpen too narrow for even the bare word, never a reading cut mid-word", () => {
    const epic = makeTestEpic("two-hosts", 400, 1);
    const statusById = new Map(epic.statusById);
    const partition = shownOfficePopulation({
      agents: epic.agents,
      namedAgentIds: busyAgentIds(statusById),
    });
    const layout = OFFICE_VIEWS.building.plan({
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
    const narrowBullpen = layout.signs.find(
      (sign) =>
        sign.kind === "plate" &&
        sign.text.startsWith("Bullpen") &&
        sign.widthTiles === 2,
    );
    if (narrowBullpen === undefined) {
      throw new Error(
        "expected two-hosts/400 Building to place a two-tile bullpen plate",
      );
    }
    const names = new Map(epic.agents.map((agent) => [agent.id, agent.name]));
    const visibleAgentIds = new Set(epic.agents.map((agent) => agent.id));
    const drawn = officeSignsToDraw({
      floors: layout.floors,
      civicTally: NO_CIVIC_COUNTS,
      clock: STILL_SIGN_CLOCK,
      signs: [narrowBullpen],
      visibleAgentIds,
      statusById,
      nameById: names,
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector: OFFICE_VIEWS.building.painter.projector(layout),
      // Use close-up to test fit independently of the count gate.
      lod: 2,
    });
    expect(drawn).toHaveLength(1);
    expect(drawn[0].text).toBe("BP");
    const available = officePlateWidthPx(narrowBullpen.widthTiles, 1);
    expect(measure("Bullpen")).toBeGreaterThan(available);
    expect(measure("BP")).toBeLessThanOrEqual(available);
  });

  /**
   * Each Towers bench here fits Solo desks. Exercise the resolver on narrower
   * plates with the same rungs as the plan's soloNames.
   */
  it("steps a solo-desks plate through its own ladder as the pod narrows", () => {
    const rungs = ["Solo desks", "Solos", "SD"];
    const widthsAndExpected: ReadonlyArray<readonly [number, string]> = [
      [18, "Solo desks"],
      [3, "Solos"],
      [2, "SD"],
    ];
    for (const [widthTiles, expected] of widthsAndExpected) {
      const sign: OfficeSign = {
        kind: "plate",
        tile: { col: 0, row: 0 },
        widthTiles,
        text: "Solo desks",
        ownerAgentId: null,
        hostId: null,
        agentIds: [],
        civicRoomId: null,
        rungs,
      };
      const drawn = officeSignsToDraw({
        floors: [],
        civicTally: NO_CIVIC_COUNTS,
        clock: STILL_SIGN_CLOCK,
        signs: [sign],
        visibleAgentIds: new Set(),
        statusById: new Map(),
        nameById: new Map(),
        hostNameById: new Map(),
        zoom: 1,
        measure,
        projector: SHIFTED_PROJECTOR,
        // This ownerless bench has no count to show at office zoom.
        lod: 2,
      });
      expect(drawn).toHaveLength(1);
      expect(drawn[0].text).toBe(expected);
    }
  });
});

/**
 * LOD 1 distinguishes reports from fixtures. LOD 0 hides all lettering and
 * LOD 2 shows it all.
 */
describe("officeSignLetteredAt - fixture lettering waits for close-up", () => {
  function minimalSign(
    overrides: Partial<OfficeSign> & { readonly kind: OfficeSignKind },
  ): OfficeSign {
    return {
      tile: { col: 0, row: 0 },
      widthTiles: 2,
      text: "",
      ownerAgentId: null,
      hostId: null,
      agentIds: [],
      civicRoomId: null,
      ...overrides,
    };
  }

  const ALL_KINDS: ReadonlyArray<OfficeSignKind> = [
    "room",
    "pod",
    "area",
    "host",
    "plate",
    "board",
    "hq-board",
    "civic",
  ];

  it("draws no lettering at overview, whatever the kind, ownership or civic reading", () => {
    for (const kind of ALL_KINDS) {
      for (const ownerAgentId of [null, "agent-1"]) {
        for (const reports of [false, true]) {
          expect(
            officeSignLetteredAt({
              sign: minimalSign({ kind, ownerAgentId }),
              lod: 0,
              reports,
            }),
          ).toBe(false);
        }
      }
    }
  });

  it("letters every kind at close-up, even an ownerless plate or a civic sign whose reading reports nothing", () => {
    for (const kind of ALL_KINDS) {
      expect(
        officeSignLetteredAt({
          sign: minimalSign({ kind, ownerAgentId: null }),
          lod: 2,
          reports: false,
        }),
      ).toBe(true);
    }
  });

  it("letters board, hq-board and host signs at office zoom unconditionally - counts and machine names move", () => {
    for (const kind of ["board", "hq-board", "host"] as const) {
      expect(
        officeSignLetteredAt({
          sign: minimalSign({ kind, ownerAgentId: null }),
          lod: 1,
          reports: false,
        }),
      ).toBe(true);
    }
  });

  it("letters a civic sign at office zoom only when its reading actually carries the room's counter", () => {
    const reporting = minimalSign({ kind: "civic", civicRoomId: "civic/1" });
    expect(
      officeSignLetteredAt({ sign: reporting, lod: 1, reports: true }),
    ).toBe(true);
    // Without a visible counter the room name is fixture text.
    expect(
      officeSignLetteredAt({ sign: reporting, lod: 1, reports: false }),
    ).toBe(false);
  });

  it("letters a room, pod or plate sign at office zoom only when it names an owner", () => {
    for (const kind of ["room", "pod", "plate"] as const) {
      expect(
        officeSignLetteredAt({
          sign: minimalSign({ kind, ownerAgentId: "agent-1" }),
          lod: 1,
          reports: false,
        }),
      ).toBe(true);
      // An adjacent board, if present, reports its count independently.
      expect(
        officeSignLetteredAt({
          sign: minimalSign({ kind, ownerAgentId: null }),
          lod: 1,
          reports: false,
        }),
      ).toBe(false);
    }
  });

  it("never letters an area sign at office zoom - an amenity is the same amenity at every zoom", () => {
    expect(
      officeSignLetteredAt({
        sign: minimalSign({ kind: "area", ownerAgentId: null }),
        lod: 1,
        reports: false,
      }),
    ).toBe(false);
  });
});

/**
 * THE CIVIC SIGN'S OWN LADDER, and the beacon a roadless ward carries.
 *
 * The renderer never truncates civic summaries. Measure pixels against
 * officePlateWidthPx because the name-plate limit would cut the count.
 */
describe("officeCivicSignText - the civic counter ladder", () => {
  const WARD_ID = "ward/0/civic/infirmary";
  const WARD_SEATS = ["bed-0", "bed-1", "bed-2", "bed-3"] as const;
  const COUNTER_RUNG = "Infirmary · 3 of 4";
  const WORD_RUNG = "Infirmary";
  const CIVIC_ZOOM = 1;

  function civicRoom(
    overrides: Partial<OfficeCivicRoom> & {
      readonly kind: OfficeCivicRoom["kind"];
      readonly name: string;
    },
  ): OfficeCivicRoom {
    return {
      civicRoomId: `civic/${overrides.kind}`,
      bounds: { col: 2, row: 2, cols: 6, rows: 4 },
      doorTile: { col: 2, row: 5 },
      signTile: { col: 2, row: 2 },
      seatIds: [],
      floorIndex: 0,
      kerbTile: null,
      ...overrides,
      // Default to rooms after spreading Partial so enclosure stays required.
      enclosure: overrides.enclosure ?? "walled",
    };
  }

  const WARD = civicRoom({
    kind: "infirmary",
    name: WORD_RUNG,
    civicRoomId: WARD_ID,
    seatIds: WARD_SEATS,
  });

  const THREE_OF_FOUR: OfficeCivicTally = {
    occupiedByRoom: new Map([[WARD_ID, 3]]),
  };

  /**
   * HOW MANY TILES AT ZOOM 1 ADMIT THIS READING.
   *
   * Derive exact fit from the font so changes to the face move the limit.
   */
  function widthTilesFor(text: string): number {
    return measure(text) / OFFICE_TILE;
  }

  function civicText(args: {
    readonly room: OfficeCivicRoom;
    readonly tally: OfficeCivicTally;
    readonly lod: 1 | 2;
    readonly widthTiles: number;
  }): string {
    return officeCivicSignText({
      room: args.room,
      tally: args.tally,
      lod: args.lod,
      widthTiles: args.widthTiles,
      zoom: CIVIC_ZOOM,
      measure,
    }).text;
  }

  it("falls to the room's word when the counter rung overflows and the word fits", () => {
    const widthTiles = widthTilesFor(WORD_RUNG);
    const available = officePlateWidthPx(widthTiles, CIVIC_ZOOM);
    expect(measure(WORD_RUNG)).toBeLessThanOrEqual(available);
    expect(measure(COUNTER_RUNG)).toBeGreaterThan(available);
    expect(
      civicText({
        room: WARD,
        tally: THREE_OF_FOUR,
        lod: 2,
        widthTiles,
      }),
    ).toBe(WORD_RUNG);
  });

  it("never drops the count when the counter rung's pixels fit, even past the name-plate character budget", () => {
    // Applying the 12-character plate limit to this 18-character counter would
    // drop a count the room can display.
    expect(COUNTER_RUNG.length).toBeGreaterThan(OFFICE_SIGN_PLATE_MAX_CHARS);
    const widthTiles = widthTilesFor(COUNTER_RUNG);
    const available = officePlateWidthPx(widthTiles, CIVIC_ZOOM);
    expect(measure(COUNTER_RUNG)).toBeLessThanOrEqual(available);
    const text = civicText({
      room: WARD,
      tally: THREE_OF_FOUR,
      lod: 2,
      widthTiles,
    });
    expect(text).toBe(COUNTER_RUNG);
  });

  it("says the counter rung at lod 1 too, now that a civic sign reports at office zoom (OFFICE_SIGN_COUNTER_LOD)", () => {
    // The count is why the sign is visible at office zoom.
    const widthTiles = widthTilesFor(COUNTER_RUNG);
    const available = officePlateWidthPx(widthTiles, CIVIC_ZOOM);
    expect(measure(COUNTER_RUNG)).toBeLessThanOrEqual(available);
    expect(
      civicText({
        room: WARD,
        tally: THREE_OF_FOUR,
        lod: 1,
        widthTiles,
      }),
    ).toBe(COUNTER_RUNG);
  });

  it("carries no count on the help desk at lod 2, even at a width a counter would fit", () => {
    const epic = makeTestEpic("one-team", 12, 1);
    const statusById = new Map(epic.statusById);
    const partition = shownOfficePopulation({
      agents: epic.agents,
      namedAgentIds: busyAgentIds(statusById),
    });
    const layout = OFFICE_VIEWS.floor.plan({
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
    const desk = layout.floors[0].civic.find(
      (room) => room.kind === "help-desk",
    );
    if (desk === undefined) throw new Error("expected a help-desk room");
    // The queue in front of the desk IS the count. It has no seats, and a
    // room with none counts nothing rather than reading `0 of 0`.
    expect(desk.seatIds).toHaveLength(0);
    const wouldBeCounter = `${desk.name} · 0 of 0`;
    const widthTiles = widthTilesFor(wouldBeCounter);
    expect(measure(wouldBeCounter)).toBeLessThanOrEqual(
      officePlateWidthPx(widthTiles, CIVIC_ZOOM),
    );
    expect(
      civicText({
        room: desk,
        tally: NO_CIVIC_COUNTS,
        lod: 2,
        widthTiles,
      }),
    ).toBe(desk.name);
  });

  it("still draws the word when even the word overflows the plate", () => {
    // The room name must survive overflow without an ellipsis. Even at close-up
    // the two-tile help desk cannot fit its name.
    const epic = makeTestEpic("one-team", 12, 1);
    const statusById = new Map(epic.statusById);
    const partition = shownOfficePopulation({
      agents: epic.agents,
      namedAgentIds: busyAgentIds(statusById),
    });
    const layout = OFFICE_VIEWS.floor.plan({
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
    const desk = layout.floors[0].civic.find(
      (room) => room.kind === "help-desk",
    );
    if (desk === undefined) throw new Error("expected a help-desk room");
    const sign = layout.signs.find(
      (entry) =>
        entry.kind === "civic" && entry.civicRoomId === desk.civicRoomId,
    );
    if (sign === undefined) throw new Error("expected the help-desk sign");
    expect(sign.widthTiles).toBe(2);
    // 10 × 6.8px + 8px padding exceeds 51.2px at zoom 1.6.
    const HELP_DESK_OVERFLOW_ZOOM = 1.6;
    const available = officePlateWidthPx(
      sign.widthTiles,
      HELP_DESK_OVERFLOW_ZOOM,
    );
    expect(measure(desk.name)).toBeGreaterThan(available);
    expect(
      officeCivicSignText({
        room: desk,
        tally: THREE_OF_FOUR,
        lod: 2,
        widthTiles: sign.widthTiles,
        zoom: HELP_DESK_OVERFLOW_ZOOM,
        measure,
      }).text,
    ).toBe(desk.name);
  });
});

/**
 * On roadless floors the beacon replaces the ambulance alarm.
 */
describe("officeSignsToDraw - the medbay beacon", () => {
  const WARD_ID = "medbay/0/civic/infirmary";
  const WARD = {
    civicRoomId: WARD_ID,
    kind: "infirmary" as const,
    bounds: { col: 2, row: 2, cols: 6, rows: 4 },
    doorTile: { col: 2, row: 5 },
    signTile: { col: 2, row: 2 },
    name: "Infirmary",
    seatIds: ["bed-0"],
    floorIndex: 0,
    hostId: null,
    enclosure: "walled" as const,
    kerbTile: null,
  };
  /**
   * Fit the full counter at zoom 1 to distinguish a missing sign from an unlit
   * beacon.
   */
  const BEACON_SIGN_TILES = 20;

  function civicSignOn(floor: OfficeFloor): OfficeSign {
    return {
      kind: "civic",
      tile: WARD.signTile,
      widthTiles: BEACON_SIGN_TILES,
      text: WARD.name,
      ownerAgentId: null,
      hostId: floor.hostId,
      agentIds: [],
      civicRoomId: WARD_ID,
    };
  }

  function resolveBeacon(args: {
    readonly floor: OfficeFloor;
    readonly occupied: number;
    readonly nowMs: number;
    readonly reducedMotion: boolean;
  }): 0 | 1 | null {
    const occupiedByRoom =
      args.occupied === 0
        ? new Map<string, number>()
        : new Map([[WARD_ID, args.occupied]]);
    const drawn = officeSignsToDraw({
      floors: [args.floor],
      civicTally: {
        occupiedByRoom,
      },
      clock: { nowMs: args.nowMs, reducedMotion: args.reducedMotion },
      signs: [civicSignOn(args.floor)],
      visibleAgentIds: new Set(),
      statusById: new Map(),
      nameById: new Map(),
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector: SHIFTED_PROJECTOR,
      lod: 2,
    });
    expect(drawn).toHaveLength(1);
    return drawn[0].sirenFrame;
  }

  it("rests on the dark frame while the roadless ward is empty, reduced motion or not", () => {
    const floor = emptyFloor({ road: null, civic: [WARD] });
    // Sample occupied blink boundaries to catch unconditional blinking. Reduced
    // motion holds the lamp lit only when occupied.
    for (const reducedMotion of [false, true]) {
      for (const nowMs of [0, 125, 250, 375, 1_000]) {
        expect(
          resolveBeacon({ floor, occupied: 0, nowMs, reducedMotion }),
        ).toBe(0);
      }
    }
  });

  it("alternates on the 250 ms boundary while a bed is taken and motion is not reduced", () => {
    expect(OFFICE_SIREN_FRAME_MS).toBe(250);
    const floor = emptyFloor({ road: null, civic: [WARD] });
    const at = (nowMs: number): 0 | 1 | null =>
      resolveBeacon({
        floor,
        occupied: 1,
        nowMs,
        reducedMotion: false,
      });
    // 0 is dark and 1 is lit. Check the exact 250 ms boundaries.
    expect(at(249)).toBe(0);
    expect(at(250)).toBe(1);
    expect(at(499)).toBe(1);
    expect(at(500)).toBe(0);
    expect(at(0)).toBe(0);
    expect(at(125)).toBe(0);
    expect(at(375)).toBe(1);
    expect(at(1_000)).toBe(0);
  });

  it("holds the lit frame at every clock while occupied under reduced motion", () => {
    // A steady dark lamp would make an occupied ward look empty.
    const floor = emptyFloor({ road: null, civic: [WARD] });
    for (const nowMs of [0, 125, 249, 250, 375, 499, 500, 1_000]) {
      expect(
        resolveBeacon({
          floor,
          occupied: 1,
          nowMs,
          reducedMotion: true,
        }),
      ).toBe(1);
    }
  });

  it("carries no beacon on an infirmary whose floor has a road", () => {
    const floor = emptyFloor({
      civic: [WARD],
      road: {
        entryTile: { col: 0, row: 15 },
        tiles: [
          { col: 0, row: 15 },
          { col: 1, row: 15 },
        ],
        exitTile: { col: 1, row: 15 },
      },
    });
    // Require the occupied sign so only the road explains a missing beacon.
    expect(
      resolveBeacon({
        floor,
        occupied: 1,
        nowMs: 250,
        reducedMotion: false,
      }),
    ).toBeNull();
  });
});

describe("officeSignsToDraw - lod 1 fixture lettering gate (feedback round 1)", () => {
  function civicRoom(
    overrides: Partial<OfficeCivicRoom> & {
      readonly kind: OfficeCivicRoom["kind"];
      readonly civicRoomId: string;
      readonly name: string;
    },
  ): OfficeCivicRoom {
    return {
      bounds: { col: 2, row: 2, cols: 6, rows: 4 },
      doorTile: { col: 2, row: 5 },
      signTile: { col: 2, row: 2 },
      seatIds: [],
      floorIndex: 0,
      enclosure: "walled",
      kerbTile: null,
      ...overrides,
    };
  }

  function civicSign(room: OfficeCivicRoom, widthTiles: number): OfficeSign {
    return {
      kind: "civic",
      tile: room.signTile,
      widthTiles,
      text: room.name,
      ownerAgentId: null,
      hostId: null,
      agentIds: [],
      civicRoomId: room.civicRoomId,
    };
  }

  it("drops an area sign at office zoom - an amenity's name is the same fact it was on the first frame", () => {
    const areaSign: OfficeSign = {
      kind: "area",
      tile: { col: 0, row: 0 },
      widthTiles: 2,
      text: "Cafeteria",
      ownerAgentId: null,
      hostId: null,
      agentIds: [],
      civicRoomId: null,
    };
    const drawn = officeSignsToDraw({
      floors: [],
      civicTally: NO_CIVIC_COUNTS,
      clock: STILL_SIGN_CLOCK,
      signs: [areaSign],
      visibleAgentIds: new Set(),
      statusById: new Map(),
      nameById: new Map(),
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector: SHIFTED_PROJECTOR,
      lod: 1,
    });
    expect(drawn).toEqual([]);
  });

  it("drops an ownerless plate at office zoom while keeping one with an owner, side by side", () => {
    const ownerless: OfficeSign = {
      kind: "plate",
      tile: { col: 0, row: 0 },
      widthTiles: 2,
      text: "Solo desks",
      ownerAgentId: null,
      hostId: null,
      agentIds: [],
      civicRoomId: null,
    };
    const owned: OfficeSign = {
      ...ownerless,
      tile: { col: 4, row: 0 },
      text: "Lead room",
      ownerAgentId: "owner-1",
    };
    const drawn = officeSignsToDraw({
      floors: [],
      civicTally: NO_CIVIC_COUNTS,
      clock: STILL_SIGN_CLOCK,
      signs: [ownerless, owned],
      visibleAgentIds: new Set(["owner-1"]),
      statusById: new Map(),
      nameById: new Map(),
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector: SHIFTED_PROJECTOR,
      lod: 1,
    });
    expect(drawn).toHaveLength(1);
    expect(drawn[0].sign).toBe(owned);
  });

  it("draws a civic sign at office zoom once its counter fits, with the counter inside its text (OFFICE_SIGN_COUNTER_LOD)", () => {
    const room = civicRoom({
      kind: "infirmary",
      civicRoomId: "civic/infirmary-wide",
      name: "Infirmary",
      seatIds: ["bed-0", "bed-1", "bed-2", "bed-3"],
    });
    const floor = emptyFloor({ civic: [room] });
    const rung = "Infirmary · 3 of 4";
    const wideWidth = Math.ceil(measure(rung) / OFFICE_TILE);
    const sign = civicSign(room, wideWidth);
    const tally: OfficeCivicTally = {
      occupiedByRoom: new Map([[room.civicRoomId, 3]]),
    };
    const drawn = officeSignsToDraw({
      floors: [floor],
      civicTally: tally,
      clock: STILL_SIGN_CLOCK,
      signs: [sign],
      visibleAgentIds: new Set(),
      statusById: new Map(),
      nameById: new Map(),
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector: SHIFTED_PROJECTOR,
      lod: 1,
    });
    expect(drawn).toHaveLength(1);
    expect(drawn[0].text).toBe(rung);
  });

  it("drops a counterless help-desk sign at office zoom - the queue in front of it is the count", () => {
    const room = civicRoom({
      kind: "help-desk",
      civicRoomId: "civic/help-desk",
      name: "Front desk",
    });
    const floor = emptyFloor({ civic: [room] });
    const sign = civicSign(room, 20);
    const drawn = officeSignsToDraw({
      floors: [floor],
      civicTally: NO_CIVIC_COUNTS,
      clock: STILL_SIGN_CLOCK,
      signs: [sign],
      visibleAgentIds: new Set(),
      statusById: new Map(),
      nameById: new Map(),
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector: SHIFTED_PROJECTOR,
      lod: 1,
    });
    expect(drawn).toEqual([]);
  });

  it("letters the archive's name alone, at close-up only, beside a ward that counts", () => {
    const archive = civicRoom({
      kind: "archive",
      civicRoomId: "civic/archive",
      name: "Archive",
    });
    const ward = civicRoom({
      kind: "infirmary",
      civicRoomId: "civic/ward",
      name: "Infirmary",
      seatIds: ["bed-0", "bed-1", "bed-2", "bed-3"],
      signTile: { col: 30, row: 2 },
    });
    const textsAt = (lod: 1 | 2): ReadonlyArray<string> =>
      officeSignsToDraw({
        floors: [emptyFloor({ civic: [archive, ward] })],
        civicTally: {
          occupiedByRoom: new Map([[ward.civicRoomId, 3]]),
        },
        clock: STILL_SIGN_CLOCK,
        signs: [civicSign(archive, 20), civicSign(ward, 20)],
        visibleAgentIds: new Set(),
        statusById: new Map(),
        nameById: new Map(),
        hostNameById: new Map(),
        zoom: 1,
        measure,
        projector: SHIFTED_PROJECTOR,
        lod,
      }).map((entry) => entry.text);

    expect(textsAt(2)).toEqual(["Archive", "Infirmary · 3 of 4"]);
    expect(textsAt(1)).toEqual(["Infirmary · 3 of 4"]);
  });

  it("keeps a roadless infirmary's beacon lettered at office zoom even when its counter does not fit the plate", () => {
    const room = civicRoom({
      kind: "infirmary",
      civicRoomId: "civic/infirmary-narrow",
      name: "Infirmary",
      seatIds: ["bed-0", "bed-1", "bed-2", "bed-3"],
    });
    // Without an ambulance the beacon must survive a missing counter.
    const floor = emptyFloor({ road: null, civic: [room] });
    // Fit only the word to force the beacon to override reports: false.
    const narrowWidth = Math.ceil(measure("Infirmary") / OFFICE_TILE);
    const available = officePlateWidthPx(narrowWidth, 1);
    expect(measure("Infirmary · 3 of 4")).toBeGreaterThan(available);
    const sign = civicSign(room, narrowWidth);
    const tally: OfficeCivicTally = {
      occupiedByRoom: new Map([[room.civicRoomId, 3]]),
    };
    const drawn = officeSignsToDraw({
      floors: [floor],
      civicTally: tally,
      clock: STILL_SIGN_CLOCK,
      signs: [sign],
      visibleAgentIds: new Set(),
      statusById: new Map(),
      nameById: new Map(),
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector: SHIFTED_PROJECTOR,
      lod: 1,
    });
    expect(drawn).toHaveLength(1);
    expect(drawn[0].text).toBe("Infirmary");
    expect(drawn[0].sirenFrame).not.toBeNull();
  });
});

describe("nameTagTextThatFits - fixup 8 the tag ladder: written, clipped, first word, initials, nothing", () => {
  /**
   * Match the renderer's unpadded, untracked 10px LABEL_FONT. Monospace
   * advances 0.6em per character, as in modelledTextWidth.
   */
  function tagMeasure(text: string): number {
    return text.length * 6;
  }

  it("rung 1: returns the name as written when the budget admits it whole", () => {
    const name = "Alpha Sitter"; // 12 chars * 6px = 72px
    expect(tagMeasure(name)).toBe(72);
    expect(
      nameTagTextThatFits({ name, widthPx: 72, measure: tagMeasure }),
    ).toBe(name);
  });

  it("rung 2: clips to an ellipsis when the written name overflows but a 9-character prefix fits", () => {
    const name = "Orchestrator"; // 12 chars, one word
    expect(tagMeasure(name)).toBeGreaterThan(60);
    // Nine letters plus ellipsis fit exactly. One more needs 66px.
    expect(
      nameTagTextThatFits({ name, widthPx: 60, measure: tagMeasure }),
    ).toBe("Orchestra…");
  });

  it("rung 3: falls to the first word when the written name and every clip overflow", () => {
    const name = "Alpha Sitter";
    // Trimming the sixth character leaves five, below the clip minimum. Alpha
    // alone fits at 30px.
    expect(
      nameTagTextThatFits({ name, widthPx: 32, measure: tagMeasure }),
    ).toBe("Alpha");
  });

  it("rung 4: falls to initials when even the first word overflows", () => {
    const name = "Alpha Sitter";
    // 16px (one tile at zoom 1): "Alpha" (30) overflows, "AS" (12) fits.
    expect(
      nameTagTextThatFits({ name, widthPx: 16, measure: tagMeasure }),
    ).toBe("AS");
  });

  it("the six-character floor: a budget that would admit only a five-character clip skips rung 2 and lands on the first word", () => {
    const name = "Ada Blackwellstein";
    // Ada Bl… needs 42px. Ada B… would fit at 36px but breaks the minimum.
    expect(
      nameTagTextThatFits({ name, widthPx: 40, measure: tagMeasure }),
    ).toBe("Ada");
  });

  it("never returns a one-letter initials set: a hyphenated single word's lone initial is refused even when it would fit", () => {
    const name = "team-4-member-1"; // one word: no spaces to split on.
    // Single initials would give many agents identical tags.
    expect(tagMeasure("t")).toBeLessThanOrEqual(20);
    expect(
      nameTagTextThatFits({ name, widthPx: 20, measure: tagMeasure }),
    ).toBeNull();
  });

  it("a hyphenated single word over a one-tile budget draws no tag at all", () => {
    const name = "team-6-member-1";
    // Hyphens leave one word and just one disallowed initial.
    expect(
      nameTagTextThatFits({ name, widthPx: 16, measure: tagMeasure }),
    ).toBeNull();
  });
});

/**
 * Civic signs can lack a wall. Float their open-room signs above the first
 * row so boards cannot hide agents, furniture or name tags. Other kinds have
 * guaranteed mounting surfaces.
 */
describe("officeSignsToDraw - a civic sign's mount follows its room's enclosure", () => {
  /**
   * Use the real Floor plan to exercise both enclosures. Infirmary and waiting
   * room have walls. Front desk and archive use the building shell.
   */
  function realFloorCivicRooms(): {
    readonly civicRooms: ReadonlyArray<OfficeCivicRoom>;
    readonly drawn: ReadonlyArray<OfficeSignToDraw>;
  } {
    const epic = makeTestEpic("triage", 200, 1);
    const statusById = new Map(epic.statusById);
    const partition = shownOfficePopulation({
      agents: epic.agents,
      namedAgentIds: busyAgentIds(statusById),
    });
    const layout = OFFICE_VIEWS.floor.plan({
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
    // Every floor's own rooms, not just the first - Floor packs one floor
    // PER HOST, and nothing here assumes this fixture has only one.
    const civicRooms = layout.floors.flatMap((floor) => floor.civic);
    const drawn = officeSignsToDraw({
      floors: layout.floors,
      civicTally: NO_CIVIC_COUNTS,
      clock: STILL_SIGN_CLOCK,
      signs: layout.signs.filter((sign) => sign.kind === "civic"),
      visibleAgentIds: new Set(),
      statusById: new Map(),
      nameById: new Map(),
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector: OFFICE_VIEWS.floor.painter.projector(layout),
      // Close-up includes every civic sign regardless of counter width.
      lod: 2,
    });
    return { civicRooms, drawn };
  }

  function mountedSignsFor(
    civicRooms: ReadonlyArray<OfficeCivicRoom>,
    drawn: ReadonlyArray<OfficeSignToDraw>,
    enclosure: OfficeCivicRoom["enclosure"],
  ): ReadonlyArray<OfficeSignToDraw> {
    const ids = new Set(
      civicRooms
        .filter((room) => room.enclosure === enclosure)
        .map((room) => room.civicRoomId),
    );
    return drawn.filter((entry) => {
      const civicRoomId = entry.sign.civicRoomId;
      return civicRoomId !== null && ids.has(civicRoomId);
    });
  }

  it("the real Floor plan still carries at least one open civic room and one walled one", () => {
    // THE NON-VACUOUS CONTROL. Both cases below hinge on the real Floor plan
    // still carrying a room of EACH enclosure: if a future change to
    // `office-layout.ts` stopped emitting a walled room, "every walled sign
    // mounts on the wall" would quietly assert nothing over an EMPTY set
    // instead of failing - `Array.prototype.every` is true on one. Checked
    // against the PLAN's own room list rather than the resolver's drawn
    // output, so a bug in the resolver cannot mask a room the plan lost.
    const { civicRooms } = realFloorCivicRooms();
    const open = civicRooms.filter((room) => room.enclosure === "open");
    const walled = civicRooms.filter((room) => room.enclosure === "walled");
    expect(open.length).toBeGreaterThan(0);
    expect(walled.length).toBeGreaterThan(0);
  });

  it("mounts an open civic room's sign floating, never on a wall it does not have", () => {
    // Floating keeps the sign clear of the furniture row.
    const { civicRooms, drawn } = realFloorCivicRooms();
    const openSigns = mountedSignsFor(civicRooms, drawn, "open");
    expect(openSigns.length).toBeGreaterThan(0);
    for (const entry of openSigns) expect(entry.mount.kind).toBe("floating");
  });

  it("mounts a walled civic room's sign on the wall", () => {
    const { civicRooms, drawn } = realFloorCivicRooms();
    const walledSigns = mountedSignsFor(civicRooms, drawn, "walled");
    expect(walledSigns.length).toBeGreaterThan(0);
    for (const entry of walledSigns) expect(entry.mount.kind).toBe("wall");
  });
});

/**
 * Together the two views emit all seven non-civic kinds, each with a guaranteed
 * mounting surface.
 */
describe("officeSignsToDraw - every non-civic sign kind mounts on a wall", () => {
  const NON_CIVIC_KINDS: ReadonlyArray<OfficeSignKind> = [
    "room",
    "pod",
    "area",
    "host",
    "plate",
    "board",
    "hq-board",
  ];

  it("resolves a real sign of every non-civic kind to mount: wall, across a Floor plan (room, pod, area) and a Building plan (host, plate, board, hq-board)", () => {
    // FLOOR is the one view whose cabins carry `room` and `pod` signs at all.
    const floorEpic = makeTestEpic("triage", 200, 1);
    const floorStatusById = new Map(floorEpic.statusById);
    const floorPartition = shownOfficePopulation({
      agents: floorEpic.agents,
      namedAgentIds: busyAgentIds(floorStatusById),
    });
    const floorLayout = OFFICE_VIEWS.floor.plan({
      agents: floorEpic.agents,
      partition: floorPartition,
      activityById: new Map(),
      occupancy: new Map(),
      needsCapacity: [],
      placesHad: new Map(),
      atWork: new Set(),
      viewport: { width: 1040, height: 700 },
      previous: null,
      draft: null,
    });
    const floorRoom = floorLayout.signs.find((sign) => sign.kind === "room");
    const floorPod = floorLayout.signs.find((sign) => sign.kind === "pod");
    const floorArea = floorLayout.signs.find((sign) => sign.kind === "area");
    if (floorRoom === undefined) {
      throw new Error("expected a real room sign on the Floor plan");
    }
    if (floorPod === undefined) {
      throw new Error("expected a real pod sign on the Floor plan");
    }
    if (floorArea === undefined) {
      throw new Error("expected a real area sign on the Floor plan");
    }
    const floorNames = new Map(
      floorEpic.agents.map((person) => [person.id, `Name ${person.id}`]),
    );
    const floorDrawn = officeSignsToDraw({
      floors: floorLayout.floors,
      civicTally: NO_CIVIC_COUNTS,
      clock: STILL_SIGN_CLOCK,
      signs: [floorRoom, floorPod, floorArea],
      visibleAgentIds: new Set(floorEpic.agents.map((person) => person.id)),
      statusById: floorStatusById,
      nameById: floorNames,
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector: OFFICE_VIEWS.floor.painter.projector(floorLayout),
      lod: 2,
    });

    // Building adds host, plate and hq-board. Widen the team board because a
    // one-tile board can lose its lettering.
    const {
      epic: buildingEpic,
      layout: buildingLayout,
      names: buildingNames,
      statusById: buildingStatusById,
    } = realObliqueSigns("building");
    const buildingHost = buildingLayout.signs.find(
      (sign) => sign.kind === "host",
    );
    const buildingPlate = buildingLayout.signs.find(
      (sign) => sign.kind === "plate",
    );
    const buildingHqBoard = buildingLayout.signs.find(
      (sign) => sign.kind === "hq-board",
    );
    if (buildingHost === undefined) {
      throw new Error("expected a real host sign on the Building plan");
    }
    if (buildingPlate === undefined) {
      throw new Error("expected a real plate sign on the Building plan");
    }
    if (buildingHqBoard === undefined) {
      throw new Error("expected a real hq-board sign on the Building plan");
    }
    const buildingBoard = realBoard(buildingLayout);
    const buildingDrawn = officeSignsToDraw({
      floors: buildingLayout.floors,
      civicTally: NO_CIVIC_COUNTS,
      clock: STILL_SIGN_CLOCK,
      signs: [buildingHost, buildingPlate, buildingHqBoard, buildingBoard],
      visibleAgentIds: new Set(buildingEpic.agents.map((person) => person.id)),
      statusById: buildingStatusById,
      nameById: buildingNames,
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector: OFFICE_VIEWS.building.painter.projector(buildingLayout),
      lod: 2,
    });

    const drawn = [...floorDrawn, ...buildingDrawn];
    const seenKinds = new Set(drawn.map((entry) => entry.sign.kind));
    // Report every wrong kind and mount in one failure.
    const offenders = drawn
      .filter((entry) => entry.mount.kind !== "wall")
      .map(
        (entry) =>
          `${entry.sign.kind} sign resolved mount "${entry.mount.kind}"`,
      );
    expect(offenders).toEqual([]);
    // Check the lettering gate left every kind represented.
    const missingKinds = NON_CIVIC_KINDS.filter((kind) => !seenKinds.has(kind));
    expect(missingKinds).toEqual([]);
  });
});

/**
 * THE FLOATING CLEARANCE'S OWN ROW, not the sign's own tile.
 *
 * Each view positions rooms independently. Four help desks put the counter one
 * row below the queue. Project the first row at the sign's column to clear
 * waiting agents. Keep higher anchors such as Campus's waiting room and the
 * oblique archive.
 */
describe("officeSignsToDraw - a floating civic sign's clearance is its room's own first row, not its sign's tile", () => {
  /**
   * Share the resolver's projector so each view measures the same row.
   */
  function realCivicRoomsFor(viewId: OfficeViewId): {
    readonly civicRooms: ReadonlyArray<OfficeCivicRoom>;
    readonly drawn: ReadonlyArray<OfficeSignToDraw>;
    readonly projector: OfficeProjector;
  } {
    const epic = makeTestEpic("triage", 200, 1);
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
    const projector = OFFICE_VIEWS[viewId].painter.projector(layout);
    const civicRooms = layout.floors.flatMap((floor) => floor.civic);
    const drawn = officeSignsToDraw({
      floors: layout.floors,
      civicTally: NO_CIVIC_COUNTS,
      clock: STILL_SIGN_CLOCK,
      signs: layout.signs.filter((sign) => sign.kind === "civic"),
      visibleAgentIds: new Set(),
      statusById: new Map(),
      nameById: new Map(),
      hostNameById: new Map(),
      zoom: 1,
      measure,
      projector,
      // Close-up avoids losing signs to width filtering.
      lod: 2,
    });
    return { civicRooms, drawn, projector };
  }

  /**
   * Join on civicRoomId and skip unmatched or walled rooms.
   */
  function openRoomEntries(
    civicRooms: ReadonlyArray<OfficeCivicRoom>,
    drawn: ReadonlyArray<OfficeSignToDraw>,
  ): ReadonlyArray<{
    readonly entry: OfficeSignToDraw;
    readonly room: OfficeCivicRoom;
  }> {
    const byId = new Map(civicRooms.map((room) => [room.civicRoomId, room]));
    const pairs: Array<{
      readonly entry: OfficeSignToDraw;
      readonly room: OfficeCivicRoom;
    }> = [];
    for (const entry of drawn) {
      const civicRoomId = entry.sign.civicRoomId;
      if (civicRoomId === null) continue;
      const room = byId.get(civicRoomId);
      if (room === undefined || room.enclosure !== "open") continue;
      pairs.push({ entry, room });
    }
    return pairs;
  }

  it("keeps every open civic room's floating clearance at or above the room's own first row, taken at the sign's own column", () => {
    const offenders: string[] = [];
    const seenViews = new Set<OfficeViewId>();
    for (const viewId of OFFICE_VIEW_IDS) {
      const { civicRooms, drawn, projector } = realCivicRoomsFor(viewId);
      for (const { entry, room } of openRoomEntries(civicRooms, drawn)) {
        seenViews.add(viewId);
        const label = `${viewId}/${room.kind}`;
        if (entry.mount.kind !== "floating") {
          offenders.push(
            `${label}: mount is "${entry.mount.kind}", not floating`,
          );
          continue;
        }
        // Two help desks have sign columns outside the room bounds.
        const roomFirstRowY = projector.project(
          entry.sign.tile.col,
          room.bounds.row,
        ).y;
        if (entry.mount.clearWorldY > roomFirstRowY) {
          offenders.push(
            `${label}: clearWorldY ${entry.mount.clearWorldY} sits below the room's first row at ${roomFirstRowY}`,
          );
          continue;
        }
        // EXACTLY THAT VALUE, not merely under it - `civicSignToDraw`'s own
        // `Math.min`, recomputed here rather than trusted.
        const expected = Math.min(entry.anchor.y, roomFirstRowY);
        if (entry.mount.clearWorldY !== expected) {
          offenders.push(
            `${label}: clearWorldY ${entry.mount.clearWorldY} !== Math.min(anchor.y, roomFirstRowY) = ${expected}`,
          );
        }
      }
    }
    expect(offenders).toEqual([]);
    // Detect a view that stopped producing open rooms.
    const missingViews = OFFICE_VIEW_IDS.filter((id) => !seenViews.has(id));
    expect(missingViews).toEqual([]);
  });

  it("actually covers the four help desks a floating plate used to drop into the queue row - Floor, City, Campus and Mission control", () => {
    // If every sign moved onto its room's top row the clearance check would
    // miss a one-row error. Require the four offset help desks.
    const coveredViews = new Set<OfficeViewId>();
    for (const viewId of OFFICE_VIEW_IDS) {
      const { civicRooms, drawn } = realCivicRoomsFor(viewId);
      for (const { room } of openRoomEntries(civicRooms, drawn)) {
        if (
          room.kind === "help-desk" &&
          room.signTile.row === room.bounds.row + 1
        ) {
          coveredViews.add(viewId);
        }
      }
    }
    const expectedViews: ReadonlyArray<OfficeViewId> = [
      "floor",
      "city",
      "campus",
      "mission-control",
    ];
    const missingHelpDeskViews = expectedViews.filter(
      (viewId) => !coveredViews.has(viewId),
    );
    expect(missingHelpDeskViews).toEqual([]);
  });

  it("does not drag a sign the plan already lettered from above its room's box back down onto it", () => {
    const offenders: string[] = [];
    let sawALiftedRoom = false;
    for (const viewId of OFFICE_VIEW_IDS) {
      const { civicRooms, drawn } = realCivicRoomsFor(viewId);
      for (const { entry, room } of openRoomEntries(civicRooms, drawn)) {
        // Smaller rows are higher, as at Campus's waiting room and the oblique
        // archive.
        if (room.signTile.row >= room.bounds.row) continue;
        sawALiftedRoom = true;
        const label = `${viewId}/${room.kind}`;
        if (entry.mount.kind !== "floating") {
          offenders.push(
            `${label}: mount is "${entry.mount.kind}", not floating`,
          );
          continue;
        }
        if (entry.mount.clearWorldY !== entry.anchor.y) {
          offenders.push(
            `${label}: clearWorldY ${entry.mount.clearWorldY} !== anchor.y ${entry.anchor.y} - the plan's own lift was undone`,
          );
        }
      }
    }
    expect(offenders).toEqual([]);
    // Require at least one sign above its room.
    expect(sawALiftedRoom).toBe(true);
  });
});

function peopleIds(count: number): ReadonlyArray<string> {
  return Array.from({ length: count }, (_unused, index) => `m${index}`);
}

function drawnSigns(args: {
  readonly signs: ReadonlyArray<OfficeSign>;
  readonly visible: ReadonlyArray<string>;
  readonly statusById: ReadonlyMap<string, OfficeAgentStatus>;
  readonly zoom: number;
}): ReadonlyArray<OfficeSignToDraw> {
  const { signs, statusById, visible, zoom } = args;
  return officeSignsToDraw({
    floors: [],
    civicTally: NO_CIVIC_COUNTS,
    clock: STILL_SIGN_CLOCK,
    signs,
    visibleAgentIds: new Set(visible),
    statusById,
    nameById: new Map([
      ["m0", "Ada King"],
      ["a", "A"],
    ]),
    hostNameById: new Map(),
    zoom,
    measure,
    projector: SHIFTED_PROJECTOR,
    lod: officeLodForZoom(zoom),
  });
}

function plateSign(overrides: Partial<OfficeSign>): OfficeSign {
  return {
    kind: "plate",
    tile: { col: 0, row: 0 },
    widthTiles: 2,
    text: "Ada King",
    ownerAgentId: "m0",
    hostId: null,
    agentIds: ["m0", "m1"],
    civicRoomId: null,
    rungs: "name",
    ...overrides,
  };
}

const NO_STATUSES: ReadonlyMap<string, OfficeAgentStatus> = new Map();

function countingPlate(
  team: ReadonlyArray<string>,
  seated: ReadonlyArray<string>,
  zoom: number,
): OfficeSignToDraw | undefined {
  return drawnSigns({
    signs: [
      plateSign({
        agentIds: team,
        seatedAgentIds: seated,
        ownerAgentId: team[0],
        text: team[0],
      }),
    ],
    visible: team,
    statusById: NO_STATUSES,
    zoom,
  }).at(0);
}

/** The zoom at which a two-tile desk is exactly as wide as this reading. */
function deskFits(text: string): number {
  return measure(text) / (2 * OFFICE_TILE);
}

describe("officeSignsToDraw - a plate over one desk counts who sits there", () => {
  const PAIR = peopleIds(2);
  const SOLOS = plateSign({
    ownerAgentId: null,
    text: "Bullpen",
    rungs: ["Bullpen", "BP"],
    seatedAgentIds: PAIR,
  });

  it.each([
    { zoom: 0.5, reads: undefined },
    { zoom: 0.7, reads: "2" },
    { zoom: deskFits("AK · 2") - 0.01, reads: "2" },
    { zoom: deskFits("AK · 2"), reads: "AK · 2" },
    { zoom: deskFits("A King · 2") - 0.01, reads: "AK · 2" },
    { zoom: deskFits("A King · 2"), reads: "A King · 2" },
    { zoom: deskFits("Ada King · 2") - 0.01, reads: "A King · 2" },
    { zoom: deskFits("Ada King · 2"), reads: "Ada King · 2" },
  ])(
    "reads $reads for a team of two at zoom $zoom: the count beside the longest name that fits",
    ({ zoom, reads }) => {
      expect(countingPlate(PAIR, PAIR, zoom)?.text).toBe(reads);
    },
  );

  it.each([
    { zoom: 0.7, reads: "2" },
    { zoom: deskFits("BP · 2"), reads: "BP · 2" },
    { zoom: deskFits("Bullpen · 2"), reads: "Bullpen · 2" },
  ])(
    "reads $reads for two solos at zoom $zoom, from the office band on",
    ({ zoom, reads }) => {
      const [drawn] = drawnSigns({
        signs: [SOLOS],
        visible: PAIR,
        statusById: NO_STATUSES,
        zoom,
      });

      expect(drawn.text).toBe(reads);
    },
  );

  it("says no count on a plate that counts nobody, and keeps a solos' one for close-up", () => {
    const [named, ...rest] = drawnSigns({
      signs: [plateSign({})],
      visible: PAIR,
      statusById: NO_STATUSES,
      zoom: 3,
    });

    expect([named.text, rest.length]).toEqual(["Ada King", 0]);
    expect(
      drawnSigns({
        signs: [{ ...SOLOS, seatedAgentIds: undefined }],
        visible: PAIR,
        statusById: NO_STATUSES,
        zoom: 1.2,
      }),
    ).toEqual([]);
  });

  it.each([
    { zoom: 0.7, seated: ["a"], reads: "1/2" },
    { zoom: 2, seated: ["a"], reads: "A · 1/2" },
    { zoom: 2, seated: ["a", "a1"], reads: "A · 2" },
  ])(
    "reads $reads at zoom $zoom with $seated of a team of two at the desk",
    ({ zoom, seated, reads }) => {
      expect(countingPlate(["a", "a1"], seated, zoom)?.text).toBe(reads);
    },
  );

  it.each([
    { seated: ["m0", "m1"], shown: ["m0", "m2"], reads: "A King · 1/2" },
    { seated: ["m0", "m1"], shown: ["m0", "m1"], reads: "Ada King · 2" },
  ])(
    "counts $reads of four people, two of them at the desk, when only $shown are shown",
    ({ seated, shown, reads }) => {
      const [drawn] = drawnSigns({
        signs: [
          plateSign({
            widthTiles: 8,
            agentIds: peopleIds(4),
            seatedAgentIds: seated,
          }),
        ],
        visible: shown,
        statusById: NO_STATUSES,
        zoom: 3,
      });

      expect(drawn.text).toBe(reads);
    },
  );

  it.each([
    { seated: 1, total: 10, reads: "1/10" },
    { seated: 10, total: 11, reads: "10/11" },
    { seated: 10, total: 100, reads: "10/100" },
    { seated: 100, total: 101, reads: "100/101" },
  ])(
    "still says $reads at the lowest lettered zoom, narrowed to its desk",
    ({ seated, total, reads }) => {
      const team = peopleIds(total);

      const drawn = countingPlate(team, team.slice(0, seated), 0.7);

      expect(drawn?.text).toBe(reads);
      expect(measure(reads)).toBeGreaterThan(officePlateWidthPx(2, 0.7));
      expect(drawn?.maxWidthPx).toBeCloseTo(officePlateWidthPx(2, 0.7));
    },
  );

  it("limits only a counting plate to the width of its desk", () => {
    const drawn = drawnSigns({
      signs: [
        plateSign({ seatedAgentIds: PAIR }),
        plateSign({ tile: { col: 4, row: 0 } }),
        boardSign({ agentIds: PAIR, widthTiles: 1 }),
      ],
      visible: PAIR,
      statusById: NO_STATUSES,
      zoom: 3,
    });

    expect(drawn.map((entry) => entry.maxWidthPx)).toEqual([96, null, null]);
  });

  it("never spells the states, however close the camera is", () => {
    const statusById = new Map<string, OfficeAgentStatus>([
      ["m0", "working"],
      ["m2", "archived"],
    ]);
    const team = peopleIds(3);

    const drawn = drawnSigns({
      signs: [
        plateSign({ agentIds: team, seatedAgentIds: team }),
        boardSign({ agentIds: team, widthTiles: 1 }),
      ],
      visible: team,
      statusById,
      zoom: 6,
    });

    expect(drawn.map((entry) => entry.text)).toEqual([
      "Ada King · 3",
      "1D 0W 1I 1A",
    ]);
  });
});

/** Every board size a count can need, from one character to four. */
const BOARD_COUNTS: ReadonlyArray<number> = [1, 9, 10, 99, 100, 999, 1000];

function boardZooms(people: number): ReadonlyArray<number> {
  const fits = measure(`${people}`) / OFFICE_TILE;
  return [0.7, 1, 1.6, fits - 0.01, fits];
}

interface Span {
  readonly text: string;
  readonly left: number;
  readonly right: number;
}

/** Where the backing of a drawn sign starts and ends on screen. */
function spanOf(entry: OfficeSignToDraw, zoom: number): Span {
  const centre =
    (officeSignCenterX(entry) - SHIFTED_PROJECTOR.project(0, 0).x) * zoom -
    entry.shiftLeftPx;
  const half = measure(entry.text) / 2;
  return { text: entry.text, left: centre - half, right: centre + half };
}

/** A lead's plate over `plateTiles` with the board of `people` at its end. */
function plateAndBoard(
  plateTiles: number,
  people: number,
  zoom: number,
): ReadonlyArray<OfficeSignToDraw> {
  const team = peopleIds(people);
  return drawnSigns({
    signs: [
      plateSign({ widthTiles: plateTiles, agentIds: team, boardTiles: 1 }),
      boardSign({
        agentIds: team,
        widthTiles: 1,
        tile: { col: plateTiles, row: 0 },
      }),
    ],
    visible: team,
    statusById: NO_STATUSES,
    zoom,
  });
}

describe("officeSignsToDraw - a board one tile wide always says how many", () => {
  it.each(BOARD_COUNTS)(
    "says %i, standing left by half of what the number needs over its tile",
    (people) => {
      const team = peopleIds(people);
      for (const zoom of boardZooms(people)) {
        const [drawn] = drawnSigns({
          signs: [boardSign({ agentIds: team, widthTiles: 1 })],
          visible: team,
          statusById: NO_STATUSES,
          zoom,
        });

        expect([zoom, drawn.text]).toEqual([zoom, `${people}`]);
        expect(drawn.shiftLeftPx).toBeCloseTo(
          Math.max(0, measure(`${people}`) - OFFICE_TILE * zoom) / 2,
        );
      }
    },
  );

  it.each([3, 9])(
    "keeps the board and a plate of %i tiles within their desks, and off each other",
    (plateTiles) => {
      for (const people of BOARD_COUNTS) {
        for (const zoom of boardZooms(people)) {
          const spans = plateAndBoard(plateTiles, people, zoom).map((entry) =>
            spanOf(entry, zoom),
          );
          const board = spans[spans.length - 1];
          const at = `${people} at ${zoom}`;

          expect([at, board.text]).toEqual([at, `${people}`]);
          expect(spans[0].left, at).toBeGreaterThanOrEqual(-1e-9);
          expect(board.right, at).toBeLessThanOrEqual(
            (plateTiles + 1) * OFFICE_TILE * zoom + 1e-9,
          );
          if (spans.length === 2) {
            expect(spans[0].right, at).toBeLessThanOrEqual(board.left + 1e-9);
          }
        }
      }
    },
  );

  it.each([
    { plateTiles: 3, people: 9, zoom: 0.7, names: ["AK"] },
    { plateTiles: 3, people: 100, zoom: 0.7, names: [] },
    { plateTiles: 9, people: 1000, zoom: 0.7, names: ["Ada King"] },
    { plateTiles: 3, people: 1, zoom: 1.5, names: ["Ada King"] },
    { plateTiles: 3, people: 1000, zoom: 1.5, names: ["A King"] },
  ])(
    "names $names on a plate of $plateTiles tiles beside a board of $people at zoom $zoom",
    ({ plateTiles, people, zoom, names }) => {
      const drawn = plateAndBoard(plateTiles, people, zoom);

      expect(drawn.map((entry) => entry.text)).toEqual([...names, `${people}`]);
    },
  );
});

describe("officePlateTextThatFits - what a board takes of the span", () => {
  it.each([
    { takenPx: 0, reads: "Ada King" },
    { takenPx: 2, reads: "A King" },
    { takenPx: 16, reads: "AK" },
    { takenPx: 43, reads: null },
  ])("names $reads with $takenPx px taken", ({ takenPx, reads }) => {
    expect(
      officePlateTextThatFits({
        rungs: ["Ada King", "A King", "AK"],
        widthTiles: 4,
        takenPx,
        zoom: 1,
        measure,
      }),
    ).toBe(reads);
  });
});

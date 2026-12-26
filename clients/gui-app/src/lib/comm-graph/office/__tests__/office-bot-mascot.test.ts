import {
  positionAt,
  shownFromTheStart,
} from "@/lib/comm-graph/office/__tests__/office-agent-fixtures";
import { busyAgentIds } from "@/lib/comm-graph/office/__tests__/busy-agent-ids";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { hitRegionFor } from "@/components/epic-canvas/comm-graph/office/office-hover-follow";
import { agentAppearance } from "@/lib/comm-graph/office/office-appearance";
import {
  __setOfficeBotMascotSizingForTests,
  clearOfficeSpriteCache,
  drawOfficeSprite,
  officeSpriteCacheKey,
  officeSpriteCacheSize,
  officeSpriteOpaqueAt,
  officeSpriteSurface,
  type OfficeBotMascotSizing,
  type RasterizedSprite,
} from "@/lib/comm-graph/office/office-pixel-art";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import {
  OFFICE_CHARACTER_HEIGHT,
  OFFICE_CHARACTER_WIDTH,
  type OfficeAgentInput,
  type OfficeAgentStatus,
  type OfficeAppearance,
  type OfficeHitRegion,
  type OfficePoint,
  type OfficeRect,
  type OfficeSceneInput,
  type OfficeSize,
  type OfficeSpriteRef,
} from "@/lib/comm-graph/office/office-types";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";
import {
  chatMascot,
  mascotFills,
  smallMascotFills,
  type MascotLook,
} from "@/lib/task-bots/mascot-mark";

const BASE_APPEARANCE: OfficeAppearance = {
  skin: "#e8b894",
  hair: "#4a3223",
  hairStyle: 1,
  shirt: "#3b6fd6",
  pants: "#3a4055",
  accent: "#d97757",
};

const SAVED_APPEARANCE: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#6aa7f5",
  eyewear: "glasses",
  accessory: "sprout",
};

const SAVED_LOOK: MascotLook = chatMascot("bot-1", SAVED_APPEARANCE);
const DEFAULT_LOOK: MascotLook = chatMascot("bot-1", null);
const FLAG_LOOK: MascotLook = chatMascot("bot-flag", {
  mark: { kind: "mascot", shape: "blob" },
  color: "#e3ad55",
  eyewear: "none",
  accessory: "flag",
});

const ALL_SIZINGS: ReadonlyArray<OfficeBotMascotSizing> = [
  "full-14",
  "small-14",
  "full-10",
];

const WHOLE_WORLD: OfficeRect = { x: 0, y: 0, width: 4000, height: 4000 };

function stubGetContext(factory: () => unknown): () => void {
  const original = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    "getContext",
  );
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: factory,
  });
  return () => {
    if (original === undefined) {
      Reflect.deleteProperty(HTMLCanvasElement.prototype, "getContext");
      return;
    }
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", original);
  };
}

function surfaceRaster(
  ref: OfficeSpriteRef,
  theme: "light" | "dark",
): RasterizedSprite {
  clearOfficeSpriteCache();
  let dimensions: { width: number; height: number } | null = null;
  const captured: { value: RasterizedSprite | null } = { value: null };
  const restore = stubGetContext(() => ({
    createImageData: (width: number, height: number) => {
      dimensions = { width, height };
      return { data: new Uint8ClampedArray(width * height * 4) };
    },
    putImageData: (image: { readonly data: Uint8ClampedArray }) => {
      if (dimensions === null) throw new Error("missing raster dimensions");
      captured.value = {
        width: dimensions.width,
        height: dimensions.height,
        pixels: image.data,
      };
    },
  }));
  try {
    officeSpriteSurface(ref, theme);
  } finally {
    restore();
  }
  const raster = captured.value;
  if (raster === null) throw new Error("sprite did not rasterize");
  return raster;
}

interface RecordedBlit {
  readonly dx: number;
  readonly dy: number;
  readonly dw: number | undefined;
  readonly dh: number | undefined;
}

function recordBlits(
  ref: OfficeSpriteRef,
  at: OfficePoint,
  theme: "light" | "dark",
): ReadonlyArray<RecordedBlit> {
  clearOfficeSpriteCache();
  const blits: RecordedBlit[] = [];
  const restore = stubGetContext(() => ({
    drawImage: (...args: ReadonlyArray<unknown>) => {
      const dx = args[1];
      const dy = args[2];
      const dw = args[3];
      const dh = args[4];
      if (typeof dx !== "number" || typeof dy !== "number") {
        throw new Error("expected numeric blit coordinates");
      }
      blits.push({
        dx,
        dy,
        dw: typeof dw === "number" ? dw : undefined,
        dh: typeof dh === "number" ? dh : undefined,
      });
    },
    createImageData: (width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
    }),
    putImageData: () => undefined,
  }));
  try {
    const ctx = document.createElement("canvas").getContext("2d");
    if (ctx === null) throw new Error("expected a stubbed 2d context");
    drawOfficeSprite(ctx, ref, at, theme);
  } finally {
    restore();
  }
  return blits;
}

function botRef(
  look: MascotLook,
  overrides: Partial<Omit<OfficeSpriteRef, "name" | "appearance">>,
): OfficeSpriteRef {
  return {
    name: "character",
    appearance: { ...BASE_APPEARANCE, botMascot: look },
    ...overrides,
  };
}

function pixelAt(
  sprite: RasterizedSprite,
  x: number,
  y: number,
): ReadonlyArray<number> {
  const offset = (y * sprite.width + x) * 4;
  return [
    sprite.pixels[offset],
    sprite.pixels[offset + 1],
    sprite.pixels[offset + 2],
    sprite.pixels[offset + 3],
  ];
}

function findAsymmetricOpaquePoint(ref: OfficeSpriteRef): OfficePoint | null {
  for (let y = 0; y < 20; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      if (
        officeSpriteOpaqueAt(ref, x, y) &&
        !officeSpriteOpaqueAt(ref, 15 - x, y)
      ) {
        return { x, y };
      }
    }
  }
  return null;
}

function expectCellBlockAlpha(
  raster: RasterizedSprite,
  origin: OfficePoint,
  cell: number,
  expectedAlpha: number,
): void {
  for (let dy = 0; dy < cell; dy += 1) {
    for (let dx = 0; dx < cell; dx += 1) {
      expect(pixelAt(raster, origin.x + dx, origin.y + dy)[3]).toBe(
        expectedAlpha,
      );
    }
  }
}

function expectRasterMatchesFills(
  raster: RasterizedSprite,
  fills: ReadonlyArray<ReadonlyArray<string | null>>,
  cell: number,
): void {
  expect(raster.height).toBe(fills.length * cell);
  expect(raster.width).toBe(fills[0].length * cell);
  for (let gy = 0; gy < fills.length; gy += 1) {
    for (let gx = 0; gx < fills[gy].length; gx += 1) {
      const expectedAlpha = fills[gy][gx] === null ? 0 : 255;
      expectCellBlockAlpha(
        raster,
        { x: gx * cell, y: gy * cell },
        cell,
        expectedAlpha,
      );
    }
  }
}

interface SceneSyncOptions {
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  readonly cursorMs: number | null;
  readonly statusById: ReadonlyMap<string, OfficeAgentStatus>;
  readonly viewport: OfficeSize;
  readonly feedSettled: boolean;
  readonly reducedMotion: boolean;
}

function buildSceneInput(options: SceneSyncOptions): OfficeSceneInput {
  return {
    agents: options.agents,
    recordedAgents: options.agents,
    visibleAgentIds: new Set(options.agents.map((entry) => entry.id)),
    statusById: options.statusById,
    partition: shownOfficePopulation({
      agents: options.agents,
      namedAgentIds: busyAgentIds(options.statusById),
    }),
    activityById: new Map(),
    viewport: options.viewport,
    pulse: null,
    pulseKey: null,
    stepMs: 600,
    position: options.cursorMs === null ? null : positionAt(options.cursorMs),
    shownSince: shownFromTheStart(options.agents.map((entry) => entry.id)),
    clockMs: 0,
    openRequestsByReceiver: new Map(),
    playing: false,
    reducedMotion: options.reducedMotion,
    feedSettled: options.feedSettled,
  };
}

function defaultSceneInput(
  agents: ReadonlyArray<OfficeAgentInput>,
  cursorMs: number | null,
): OfficeSceneInput {
  return buildSceneInput({
    agents,
    cursorMs,
    statusById: new Map(),
    viewport: { width: 960, height: 560 },
    feedSettled: false,
    reducedMotion: false,
  });
}

afterEach(() => {
  __setOfficeBotMascotSizingForTests(null);
  clearOfficeSpriteCache();
  vi.restoreAllMocks();
});

describe("office bot mascot sprites", () => {
  it.each([
    { sizing: "full-14" as const, cell: 1, drawSize: 14 },
    { sizing: "small-14" as const, cell: 2, drawSize: 14 },
    { sizing: "full-10" as const, cell: 1, drawSize: 10 },
  ])(
    "rasterizes and blits a bot's saved mascot for sizing $sizing",
    ({ sizing, cell, drawSize }) => {
      __setOfficeBotMascotSizingForTests(sizing);
      const ref = botRef(SAVED_LOOK, { pose: "sit", facing: "up" });
      const savedRaster = surfaceRaster(ref, "dark");
      const defaultRaster = surfaceRaster(
        botRef(DEFAULT_LOOK, { pose: "sit", facing: "up" }),
        "dark",
      );

      expect(savedRaster.pixels.some((channel) => channel > 0)).toBe(true);
      expect(Array.from(savedRaster.pixels)).not.toEqual(
        Array.from(defaultRaster.pixels),
      );

      const fills =
        sizing === "small-14"
          ? smallMascotFills(SAVED_LOOK, { expression: "idle", beat: 0 })
          : mascotFills(SAVED_LOOK, { expression: "idle", beat: 0 });
      expectRasterMatchesFills(savedRaster, fills, cell);

      const at = { x: 100, y: 200 };
      const blits = recordBlits(ref, at, "dark");
      expect(blits).toHaveLength(1);
      const [blit] = blits;
      expect(blit.dw).toBe(drawSize);
      expect(blit.dh).toBe(drawSize);
      expect(blit.dx).toBeGreaterThanOrEqual(at.x);
      expect(blit.dy).toBeGreaterThanOrEqual(at.y);
      expect(blit.dx + (blit.dw ?? 0)).toBeLessThanOrEqual(at.x + 16);
      expect(blit.dy + (blit.dh ?? 0)).toBeLessThanOrEqual(at.y + 20);
    },
  );

  it("keeps seated poses front-facing across up and down facings", () => {
    const refUp = botRef(SAVED_LOOK, { pose: "sit", facing: "up" });
    const refDown = botRef(SAVED_LOOK, { pose: "sit", facing: "down" });

    expect(officeSpriteCacheKey(refUp, "dark")).toBe(
      officeSpriteCacheKey(refDown, "dark"),
    );

    const restore = stubGetContext(() => ({
      createImageData: (width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4),
      }),
      putImageData: () => undefined,
    }));
    try {
      const surfaceUp = officeSpriteSurface(refUp, "dark");
      const surfaceDown = officeSpriteSurface(refDown, "dark");
      expect(surfaceUp).not.toBeNull();
      expect(surfaceDown).toBe(surfaceUp);
      expect(officeSpriteCacheSize()).toBe(1);
    } finally {
      restore();
    }
  });

  it("gives type1 and type2 distinct working beats and bounces type2 1px higher", () => {
    const type1 = botRef(SAVED_LOOK, { pose: "type1", facing: "up" });
    const type2 = botRef(SAVED_LOOK, { pose: "type2", facing: "up" });

    expect(officeSpriteCacheKey(type1, "dark")).not.toBe(
      officeSpriteCacheKey(type2, "dark"),
    );
    expect(Array.from(surfaceRaster(type1, "dark").pixels)).not.toEqual(
      Array.from(surfaceRaster(type2, "dark").pixels),
    );

    const [blit1] = recordBlits(type1, { x: 10, y: 20 }, "dark");
    const [blit2] = recordBlits(type2, { x: 10, y: 20 }, "dark");
    expect(blit2.dy).toBe(blit1.dy - 1);
  });

  it("draws crash and archived seated poses with the same closed-eye away expression", () => {
    const sit = botRef(SAVED_LOOK, { pose: "sit", facing: "up" });
    const crash = botRef(SAVED_LOOK, { pose: "crash", facing: "up" });
    const archived = botRef(SAVED_LOOK, {
      pose: "sit",
      facing: "up",
      archived: true,
    });

    expect(officeSpriteCacheKey(crash, "dark")).toBe(
      officeSpriteCacheKey(archived, "dark"),
    );
    expect(officeSpriteCacheKey(crash, "dark")).not.toBe(
      officeSpriteCacheKey(sit, "dark"),
    );
    expect(Array.from(surfaceRaster(crash, "dark").pixels)).not.toEqual(
      Array.from(surfaceRaster(sit, "dark").pixels),
    );
  });

  it("mirrors walking left horizontally for an asymmetric accessory and bounces walk1 1px higher than walk2", () => {
    const walk1Right = botRef(FLAG_LOOK, { pose: "walk1", facing: "right" });
    const walk1Left = botRef(FLAG_LOOK, { pose: "walk1", facing: "left" });
    const walk2Right = botRef(FLAG_LOOK, { pose: "walk2", facing: "right" });

    expect(officeSpriteCacheKey(walk1Left, "dark")).not.toBe(
      officeSpriteCacheKey(walk1Right, "dark"),
    );

    const rasterRight = surfaceRaster(walk1Right, "dark");
    const rasterLeft = surfaceRaster(walk1Left, "dark");
    expect(Array.from(rasterLeft.pixels)).not.toEqual(
      Array.from(rasterRight.pixels),
    );
    for (let y = 0; y < rasterRight.height; y += 1) {
      for (let x = 0; x < rasterRight.width; x += 1) {
        expect(pixelAt(rasterLeft, x, y)).toEqual(
          pixelAt(rasterRight, rasterRight.width - 1 - x, y),
        );
      }
    }

    const [blitWalk1] = recordBlits(walk1Right, { x: 10, y: 20 }, "dark");
    const [blitWalk2] = recordBlits(walk2Right, { x: 10, y: 20 }, "dark");
    expect(blitWalk1.dy).toBe(blitWalk2.dy - 1);
  });

  it("changes cache key and surface when shape, color, eyewear, or accessory changes and reuses cached surfaces", () => {
    const looks: ReadonlyArray<MascotLook> = [
      SAVED_LOOK,
      chatMascot("bot-1", {
        ...SAVED_APPEARANCE,
        mark: { kind: "mascot", shape: "ghost" },
      }),
      chatMascot("bot-1", { ...SAVED_APPEARANCE, color: "#ee7fb6" }),
      chatMascot("bot-1", { ...SAVED_APPEARANCE, eyewear: "visor" }),
      chatMascot("bot-1", { ...SAVED_APPEARANCE, accessory: "halo" }),
    ];
    const refs = looks.map((look) =>
      botRef(look, { pose: "sit", facing: "up" }),
    );
    const keys = refs.map((ref) => officeSpriteCacheKey(ref, "dark"));
    expect(new Set(keys).size).toBe(looks.length);

    const restore = stubGetContext(() => ({
      createImageData: (width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4),
      }),
      putImageData: () => undefined,
    }));
    try {
      const surfaces = refs.map((ref) => officeSpriteSurface(ref, "dark"));
      expect(new Set(surfaces).size).toBe(looks.length);
      expect(officeSpriteSurface(refs[0], "dark")).toBe(surfaces[0]);
    } finally {
      restore();
    }
  });

  it("distinguishes cache keys and surfaces when raw ramp hue differs despite identical rounded tones", () => {
    const lookA = chatMascot("bot-hue", {
      mark: { kind: "mascot", shape: "blob" },
      color: "#ff7f00",
      eyewear: "none",
      accessory: "antenna",
    });
    const lookB = chatMascot("bot-hue", {
      mark: { kind: "mascot", shape: "blob" },
      color: "#ff8000",
      eyewear: "none",
      accessory: "antenna",
    });
    expect(lookA.ramp.tones).toEqual(lookB.ramp.tones);
    expect(lookA.ramp.hue).not.toBe(lookB.ramp.hue);

    for (const sizing of ALL_SIZINGS) {
      __setOfficeBotMascotSizingForTests(sizing);
      clearOfficeSpriteCache();
      const refA = botRef(lookA, { pose: "sit", facing: "up" });
      const refB = botRef(lookB, { pose: "sit", facing: "up" });
      expect(officeSpriteCacheKey(refA, "dark")).not.toBe(
        officeSpriteCacheKey(refB, "dark"),
      );

      let dimensions: { width: number; height: number } | null = null;
      const rasters: RasterizedSprite[] = [];
      const restore = stubGetContext(() => ({
        createImageData: (width: number, height: number) => {
          dimensions = { width, height };
          return { data: new Uint8ClampedArray(width * height * 4) };
        },
        putImageData: (image: { readonly data: Uint8ClampedArray }) => {
          if (dimensions === null) throw new Error("missing raster dimensions");
          rasters.push({
            width: dimensions.width,
            height: dimensions.height,
            pixels: image.data,
          });
        },
      }));
      try {
        const surfaceA = officeSpriteSurface(refA, "dark");
        const surfaceB = officeSpriteSurface(refB, "dark");
        expect(surfaceA).not.toBeNull();
        expect(surfaceB).not.toBeNull();
        expect(surfaceB).not.toBe(surfaceA);
        expect(rasters).toHaveLength(2);
        expect(Array.from(rasters[0].pixels)).not.toEqual(
          Array.from(rasters[1].pixels),
        );
      } finally {
        restore();
      }
    }
  });

  it("reports opacity using pixel-centre sampling for full-14 and mirrors on left facing", () => {
    __setOfficeBotMascotSizingForTests("full-14");
    const seated = botRef(SAVED_LOOK, { pose: "sit", facing: "up" });
    expect(officeSpriteOpaqueAt(seated, 8, 12)).toBe(true);
    expect(officeSpriteOpaqueAt(seated, 0, 0)).toBe(false);
    expect(officeSpriteOpaqueAt(seated, 15, 19)).toBe(false);
    expect(officeSpriteOpaqueAt(seated, 2, 6)).toBe(false);
    expect(officeSpriteOpaqueAt(seated, 5, 6)).toBe(true);

    const fills = mascotFills(SAVED_LOOK, { expression: "idle", beat: 0 });
    for (let y = 0; y < 20; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        const rx = x - 1;
        const ry = y - 3;
        const inBox = rx >= 0 && rx < 14 && ry >= 0 && ry < 14;
        const expected =
          inBox &&
          fills[Math.floor(((ry + 0.5) * 10) / 14)][
            Math.floor(((rx + 0.5) * 10) / 14)
          ] !== null;
        expect(officeSpriteOpaqueAt(seated, x, y)).toBe(expected);
      }
    }

    const walkRight = botRef(FLAG_LOOK, { pose: "walk1", facing: "right" });
    const walkLeft = botRef(FLAG_LOOK, { pose: "walk1", facing: "left" });
    const asymmetric = findAsymmetricOpaquePoint(walkRight);
    expect(asymmetric).not.toBeNull();
    if (asymmetric === null) return;
    expect(
      officeSpriteOpaqueAt(walkLeft, 15 - asymmetric.x, asymmetric.y),
    ).toBe(true);
    expect(officeSpriteOpaqueAt(walkLeft, asymmetric.x, asymmetric.y)).toBe(
      false,
    );
  });

  it("performs zero Array.prototype.join calls across 1,000 warm drawOfficeSprite blits", () => {
    const ref = botRef(SAVED_LOOK, { pose: "sit", facing: "up" });
    const restore = stubGetContext(() => ({
      drawImage: () => undefined,
      createImageData: (width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4),
      }),
      putImageData: () => undefined,
    }));
    const joinSpy = vi.spyOn(Array.prototype, "join");
    try {
      const ctx = document.createElement("canvas").getContext("2d");
      if (ctx === null) throw new Error("expected a stubbed 2d context");
      drawOfficeSprite(ctx, ref, { x: 10, y: 20 }, "dark");
      joinSpy.mockClear();

      for (let i = 0; i < 1000; i += 1) {
        drawOfficeSprite(ctx, ref, { x: 10, y: 20 }, "dark");
      }

      expect(joinSpy).toHaveBeenCalledTimes(0);
      expect(officeSpriteCacheSize()).toBe(1);
    } finally {
      joinSpy.mockRestore();
      restore();
    }
  });
});

describe("OfficeScene bot mascot integration", () => {
  function makeBotInput(
    id: string,
    look: MascotLook,
    archived: boolean,
    archivedAt: number | null,
  ): OfficeAgentInput {
    return {
      id,
      name: `Bot ${id}`,
      kind: "chat",
      hostId: "host-1",
      archivedAt,
      modelTier: "medium",
      harnessId: null,
      model: null,
      parentId: null,
      archived,
      createdAt: 1,
      appearance: {
        ...agentAppearance(id, "chat", null),
        botMascot: look,
      },
    };
  }

  function characterDrawable(scene: OfficeScene) {
    const frame = scene.frame(2, WHOLE_WORLD);
    const found = frame.actors.find(
      (drawable) =>
        drawable.kind === "sprite" && drawable.sprite.name === "character",
    );
    if (found === undefined || found.kind !== "sprite") {
      throw new Error("expected a character sprite drawable");
    }
    return found;
  }

  function requireCharacterRegion(
    regions: ReadonlyArray<OfficeHitRegion>,
    agentId: string,
  ): OfficeHitRegion {
    const found = regions.find(
      (region) =>
        region.agentId === agentId &&
        region.rect.width === OFFICE_CHARACTER_WIDTH &&
        region.rect.height === OFFICE_CHARACTER_HEIGHT,
    );
    if (found === undefined) {
      throw new Error(`expected character hit region for ${agentId}`);
    }
    return found;
  }

  it("sets archived on the character sprite only when archived as of the cursor", () => {
    const scene = new OfficeScene(OFFICE_VIEWS.floor, null);
    const bot = makeBotInput("bot-1", SAVED_LOOK, true, 500);

    scene.sync(defaultSceneInput([bot], 100));
    expect(characterDrawable(scene).sprite.archived).toBeUndefined();

    scene.sync(defaultSceneInput([bot], 1000));
    expect(characterDrawable(scene).sprite.archived).toBe(true);
  });

  it("updates appearance.botMascot on sync without moving the bot's seat position", () => {
    const scene = new OfficeScene(OFFICE_VIEWS.floor, null);
    scene.sync(
      defaultSceneInput([makeBotInput("bot-1", SAVED_LOOK, false, null)], null),
    );
    const before = characterDrawable(scene);
    expect(before.sprite.appearance?.botMascot).toEqual(SAVED_LOOK);

    const updatedLook = chatMascot("bot-1", {
      ...SAVED_APPEARANCE,
      color: "#63c58e",
    });
    scene.sync(
      defaultSceneInput(
        [makeBotInput("bot-1", updatedLook, false, null)],
        null,
      ),
    );
    const after = characterDrawable(scene);
    expect(after.sprite.appearance?.botMascot).toEqual(updatedLook);
    expect(after.x).toBe(before.x);
    expect(after.y).toBe(before.y);
  });

  it("still draws status pips at LOD 0 instead of character sprites", () => {
    const scene = new OfficeScene(OFFICE_VIEWS.floor, null);
    scene.sync(
      defaultSceneInput([makeBotInput("bot-1", SAVED_LOOK, false, null)], null),
    );
    const overview = scene.frame(0, WHOLE_WORLD);

    expect(
      overview.actors.some(
        (drawable) => drawable.kind === "pip" && drawable.agentId === "bot-1",
      ),
    ).toBe(true);
    expect(
      overview.actors.every((drawable) => drawable.kind !== "sprite"),
    ).toBe(true);
  });

  it.each(ALL_SIZINGS)(
    "resolves overlapping bot characters by opaque mascot pixels in both hitTest and hitRegionFor (%s)",
    (sizing) => {
      __setOfficeBotMascotSizingForTests(sizing);
      const agents: ReadonlyArray<OfficeAgentInput> = Array.from(
        { length: 12 },
        (_, index) => {
          const id = `bot-${index}`;
          return {
            ...makeBotInput(id, chatMascot(id, SAVED_APPEARANCE), false, null),
            createdAt: index + 1,
          };
        },
      );
      const statusById = new Map<string, OfficeAgentStatus>(
        agents.map((entry) => [entry.id, "attention"]),
      );
      const scene = new OfficeScene(OFFICE_VIEWS.floor, null);
      scene.sync(
        buildSceneInput({
          agents,
          cursorMs: null,
          statusById,
          viewport: { width: 390, height: 700 },
          feedSettled: true,
          reducedMotion: true,
        }),
      );

      const frame = scene.frame(1, WHOLE_WORLD);
      const bot3 = requireCharacterRegion(frame.hitRegions, "bot-3");
      const bot2 = requireCharacterRegion(frame.hitRegions, "bot-2");
      expect({ x: bot3.rect.x, y: bot3.rect.y }).toEqual({ x: 304, y: 876 });
      expect({ x: bot2.rect.x, y: bot2.rect.y }).toEqual({ x: 304, y: 892 });

      const bot3Point: OfficePoint = { x: 312.5, y: 894.5 };
      expect(scene.hitTest(bot3Point)).toBe("bot-3");
      expect(hitRegionFor(frame.hitRegions, bot3Point)?.agentId).toBe("bot-3");

      const bot2Point: OfficePoint = { x: 312.5, y: 904.5 };
      expect(scene.hitTest(bot2Point)).toBe("bot-2");
      expect(hitRegionFor(frame.hitRegions, bot2Point)?.agentId).toBe("bot-2");
    },
  );

  it("retains generous single-character corner hit and desk fallback in both hitTest and hitRegionFor", () => {
    const scene = new OfficeScene(OFFICE_VIEWS.floor, null);
    scene.sync(
      defaultSceneInput([makeBotInput("bot-1", SAVED_LOOK, false, null)], null),
    );
    const frame = scene.frame(2, WHOLE_WORLD);
    const character = requireCharacterRegion(frame.hitRegions, "bot-1");

    expect(officeSpriteOpaqueAt(characterDrawable(scene).sprite, 0, 0)).toBe(
      false,
    );
    const corner: OfficePoint = {
      x: character.rect.x + 0.5,
      y: character.rect.y + 0.5,
    };
    expect(scene.hitTest(corner)).toBe("bot-1");
    expect(hitRegionFor(frame.hitRegions, corner)?.agentId).toBe("bot-1");

    const desk = frame.hitRegions.find(
      (region) => region.agentId === "bot-1" && region !== character,
    );
    if (desk === undefined) {
      throw new Error("expected desk hit region for bot-1");
    }
    const deskPoint: OfficePoint = {
      x: desk.rect.x + desk.rect.width - 1,
      y: desk.rect.y + 1,
    };
    const outsideCharacter =
      deskPoint.x < character.rect.x ||
      deskPoint.x >= character.rect.x + character.rect.width ||
      deskPoint.y < character.rect.y ||
      deskPoint.y >= character.rect.y + character.rect.height;
    expect(outsideCharacter).toBe(true);
    expect(scene.hitTest(deskPoint)).toBe("bot-1");
    expect(hitRegionFor(frame.hitRegions, deskPoint)?.agentId).toBe("bot-1");
  });
});

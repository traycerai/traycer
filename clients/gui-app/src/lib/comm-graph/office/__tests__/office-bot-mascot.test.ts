import { afterEach, describe, expect, it } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { agentAppearance } from "@/lib/comm-graph/office/office-appearance";
import {
  clearOfficeSpriteCache,
  drawOfficeSprite,
  officeSpriteCacheKey,
  officeSpriteCacheSize,
  officeSpriteOpaqueAt,
  officeSpriteSurface,
  type RasterizedSprite,
} from "@/lib/comm-graph/office/office-pixel-art";
import { partitionOfficePopulation } from "@/lib/comm-graph/office/office-population";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import {
  type OfficeAgentInput,
  type OfficeAgentStatus,
  type OfficeAppearance,
  type OfficePoint,
  type OfficeRect,
  type OfficeSceneInput,
  type OfficeSpriteRef,
} from "@/lib/comm-graph/office/office-types";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";
import {
  chatMascot,
  mascotFills,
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
    drawImage: (
      _surface: unknown,
      dx: number,
      dy: number,
      dw: number | undefined,
      dh: number | undefined,
    ) => {
      blits.push({ dx, dy, dw, dh });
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

function buildSceneInput(
  agents: ReadonlyArray<OfficeAgentInput>,
  cursorMs: number | null,
): OfficeSceneInput {
  const statusById = new Map<string, OfficeAgentStatus>();
  return {
    agents,
    visibleAgentIds: new Set(agents.map((entry) => entry.id)),
    statusById,
    partition: partitionOfficePopulation({
      agents,
      statusById,
      previous: null,
    }),
    activityById: new Map(),
    viewport: { width: 960, height: 560 },
    pulse: null,
    pulseKey: null,
    stepMs: 600,
    cursorMs,
    clockMs: 0,
    openRequestsByReceiver: new Map(),
    playing: false,
    reducedMotion: false,
    feedSettled: false,
  };
}

afterEach(() => {
  clearOfficeSpriteCache();
});

describe("office bot mascot sprites", () => {
  it("rasterizes a bot's saved mascot matching mascotFills and blits once inside the 16x20 box", () => {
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

    const fills = mascotFills(SAVED_LOOK, { expression: "idle", beat: 0 });
    expect(savedRaster.height).toBe(fills.length);
    expect(savedRaster.width).toBe(fills[0].length);
    for (let y = 0; y < fills.length; y += 1) {
      for (let x = 0; x < fills[y].length; x += 1) {
        const alpha = pixelAt(savedRaster, x, y)[3];
        expect(alpha).toBe(fills[y][x] === null ? 0 : 255);
      }
    }

    const at = { x: 100, y: 200 };
    const blits = recordBlits(ref, at, "dark");
    expect(blits).toHaveLength(1);
    const [blit] = blits;
    expect(blit.dw).toBeDefined();
    expect(blit.dh).toBeDefined();
    expect(blit.dx).toBeGreaterThanOrEqual(at.x);
    expect(blit.dy).toBeGreaterThanOrEqual(at.y);
    expect(blit.dx + (blit.dw ?? 0)).toBeLessThanOrEqual(at.x + 16);
    expect(blit.dy + (blit.dh ?? 0)).toBeLessThanOrEqual(at.y + 20);
  });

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

  it("reports opacity inside filled body cells, false outside the box, and mirrors on left facing", () => {
    const seated = botRef(SAVED_LOOK, { pose: "sit", facing: "up" });
    expect(officeSpriteOpaqueAt(seated, 8, 12)).toBe(true);
    expect(officeSpriteOpaqueAt(seated, 0, 0)).toBe(false);
    expect(officeSpriteOpaqueAt(seated, 15, 19)).toBe(false);

    const walkRight = botRef(FLAG_LOOK, { pose: "walk1", facing: "right" });
    const walkLeft = botRef(FLAG_LOOK, { pose: "walk1", facing: "left" });
    let asymmetric: { x: number; y: number } | null = null;
    for (let y = 0; y < 20 && asymmetric === null; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        if (
          officeSpriteOpaqueAt(walkRight, x, y) &&
          !officeSpriteOpaqueAt(walkRight, 15 - x, y)
        ) {
          asymmetric = { x, y };
          break;
        }
      }
    }
    expect(asymmetric).not.toBeNull();
    if (asymmetric === null) return;
    expect(
      officeSpriteOpaqueAt(walkLeft, 15 - asymmetric.x, asymmetric.y),
    ).toBe(true);
    expect(officeSpriteOpaqueAt(walkLeft, asymmetric.x, asymmetric.y)).toBe(
      false,
    );
  });
});

describe("OfficeScene bot mascot integration", () => {
  function makeBotInput(
    look: MascotLook,
    archived: boolean,
    archivedAt: number | null,
  ): OfficeAgentInput {
    return {
      id: "bot-1",
      name: "Blue Cat Bot",
      kind: "chat",
      hostId: "host-1",
      archivedAt,
      modelTier: "standard",
      harnessId: null,
      model: null,
      parentId: null,
      archived,
      createdAt: 1,
      appearance: {
        ...agentAppearance("bot-1", "chat", null),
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

  it("sets archived on the character sprite only when archived as of the cursor", () => {
    const scene = new OfficeScene(OFFICE_VIEWS.floor, null);
    const bot = makeBotInput(SAVED_LOOK, true, 500);

    scene.sync(buildSceneInput([bot], 100));
    expect(characterDrawable(scene).sprite.archived).toBeUndefined();

    scene.sync(buildSceneInput([bot], 1000));
    expect(characterDrawable(scene).sprite.archived).toBe(true);
  });

  it("updates appearance.botMascot on sync without moving the bot's seat position", () => {
    const scene = new OfficeScene(OFFICE_VIEWS.floor, null);
    scene.sync(buildSceneInput([makeBotInput(SAVED_LOOK, false, null)], null));
    const before = characterDrawable(scene);
    expect(before.sprite.appearance?.botMascot).toEqual(SAVED_LOOK);

    const updatedLook = chatMascot("bot-1", {
      ...SAVED_APPEARANCE,
      color: "#63c58e",
    });
    scene.sync(buildSceneInput([makeBotInput(updatedLook, false, null)], null));
    const after = characterDrawable(scene);
    expect(after.sprite.appearance?.botMascot).toEqual(updatedLook);
    expect(after.x).toBe(before.x);
    expect(after.y).toBe(before.y);
  });

  it("still draws status pips at LOD 0 instead of character sprites", () => {
    const scene = new OfficeScene(OFFICE_VIEWS.floor, null);
    scene.sync(buildSceneInput([makeBotInput(SAVED_LOOK, false, null)], null));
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
});

import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import skyPhoto from "@/assets/brand/gradient-bg.jpg";
import type { MascotExpression } from "@/lib/task-bots/mascot-mark";
import {
  BOXES,
  CREW_AT,
  CREW_ON_THE_BENCH,
  drawBehind,
  drawBoxes,
  drawInFront,
  RESIDENTS,
  SANDBOXES,
  type Caller,
  type HeavyWork,
  type Resident,
} from "./living";
import {
  clamp,
  createMascots,
  easeOut,
  fill,
  MASCOT_CELLS,
  mascotLook,
  repeatableRandom,
  surfaceOf,
} from "./pixels";
import {
  drawRooms,
  drawWalls,
  FLOOR_COUNT,
  lampAt,
  ROOM_HEIGHT,
  ROOM_WIDTH,
  socketAt,
  WALL_HEIGHT,
} from "./rooms";
import {
  FLOOR,
  isSetupStep,
  roomOf,
  TOUR_SERVICES,
  type TourScene,
} from "./scene";
import {
  drawScaffold,
  drawShell,
  FLOOR_HEIGHT,
  floorLevel,
  floorTop,
  groundLevel,
  LEFT,
  SKY_HEIGHT,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from "./shell";
import { drawConfetti, drawSkylines, scatterStars, SIGNS } from "./sky";

/** Below this width the page puts its words under the building. */
const NARROW_STAGE_WIDTH = 760;

/** How much of a room the page leaves in view, from its floor up. */
const GROUND_HEIGHT = 40;
/** How much light the rooms have before the lights are turned on. */
const NIGHT_LIGHT = 0.1;
/** And the room in view before its own lamp is. */
const LAMP_OFF_LIGHT = 0.24;

/** How dark a floor without any light is. */
const DARK = 0.94;
const darkness = (alpha: number): string => `rgba(4,12,16,${alpha})`;

/** The middle of the lift, left of the rooms. */
const LIFT_X = -26;
/** Where the person's bot stops on each floor, and what it stands on. */
const STOPS = [150, 48, 62, 88, 62, SANDBOXES[0]];
const STEPS_UP = [10, 0, 0, 0, 0, 8];
/** On the roof it stays by the laptop, up to the last screen. */
const STOP_BY_THE_LAPTOP = 100;
/** In the setup it stands beside the boxes it brings in. */
const STOP_BY_THE_BOXES = 118;
/** Where the person's own bots wait, once the one that rode along is there. */
const FRIENDS_AT = [104, 70];
/**
 * When the first of them steps out of the lift, in seconds after the last
 * screen came. Its row in the page lights up as it gets to its place.
 */
const FRIENDS_STEP_OUT = 0.8;

/** How far into its work a room is shown when nothing moves, in seconds. */
const CALM_TIME = 2;
/** How long a bot of the setup's crew takes to drop in, in seconds. */
const DROP_SECONDS = 0.55;
/** How much the sign lights up around it over the bot being made. */
const SIGN_OVER_THE_BILLBOARD = 0.3;
/** How much of its glow the sign keeps once somebody dresses the bot under it. */
const GLOW_DIMMED = 0.35;
const CEILING_LAMPS: ReadonlyArray<readonly [x: number, color: string] | null> =
  [
    [60, "#e8b865"],
    [90, "#d9685c"],
    [60, "#db8455"],
    [90, "#e8b23f"],
    [46, "#c9b0ff"],
    null,
  ];
type Lamp = readonly [x: number, y: number, radius: number, rgb: string];
const LAMPS: ReadonlyArray<readonly Lamp[]> = [
  [
    [60, 14, 80, "255,205,130"],
    [150, 50, 90, "255,214,150"],
  ],
  [
    [90, 14, 90, "255,205,140"],
    [48, 62, 60, "255,226,163"],
    [237, 32, 60, "180,210,255"],
  ],
  [
    [60, 14, 90, "255,190,130"],
    [184, 40, 100, "120,220,235"],
  ],
  [
    [90, 14, 90, "255,200,120"],
    [144, 60, 70, "255,150,100"],
  ],
  [
    [46, 14, 90, "205,185,255"],
    [184, 40, 120, "190,205,255"],
  ],
  [
    [SANDBOXES[0], 72, 44, "90,150,160"],
    [SANDBOXES[1], 72, 44, "90,150,160"],
    [SANDBOXES[2], 72, 44, "90,150,160"],
    [70, 40, 110, "255,212,130"],
  ],
];
const STREET_CAT = mascotLook("cat", "#8d9bb0", "none", "none");

export interface Building {
  /** What the person chose or where they went. */
  readonly show: (scene: TourScene) => void;
  readonly dispose: () => void;
}

interface Camera {
  x: number;
  y: number;
  scale: number;
}

interface CameraTarget extends Camera {
  /** Where the camera's point sits on the page. */
  readonly pageX: number;
  readonly pageY: number;
}

const crewKey = (look: ChatAppearance): string =>
  `${look.mark?.shape ?? ""} ${look.color ?? ""}`;

function loadImage(source: string, loaded: () => void): HTMLImageElement {
  const image = new Image();
  image.addEventListener("load", loaded);
  image.src = source;
  return image;
}

const drawable = (image: HTMLImageElement): boolean =>
  image.complete && image.naturalWidth > 0;

/**
 * The building of the What's new tour: a pixel world drawn into its own small
 * picture, then lit and scaled onto `canvas` in the page's full resolution.
 * On a floor, `ground` is the part of the page the room's floor and its bots
 * fill; its lower edge is the floor.
 * It runs until `dispose`, and with `calm` (reduced motion) it holds still and
 * is drawn only when something it shows changes.
 */
export function createBuilding(options: {
  readonly canvas: HTMLCanvasElement;
  readonly ground: HTMLElement;
  readonly scene: TourScene;
  readonly calm: boolean;
}): Building {
  const { canvas, ground, calm } = options;
  const page = canvas.getContext("2d");
  if (page === null) throw new Error("This window cannot draw a canvas.");
  const out = page;

  const random = repeatableRandom(7);
  const mascot = createMascots();
  const world = surfaceOf(WORLD_WIDTH, WORLD_HEIGHT);
  const rooms = drawRooms(random);
  const walls = drawWalls();
  const shell = drawShell();
  const skylines = drawSkylines(random);
  const stars = scatterStars(random);

  let stale = true;
  const redraw = (): void => {
    stale = true;
  };
  const photo = loadImage(skyPhoto, redraw);
  const marks = TOUR_SERVICES.map((service) => loadImage(service.mark, redraw));

  let scene = options.scene;
  let clock = 0;
  let burstAt = -99;
  let dressing = false;
  /** Every light, on the way to the last screen. */
  let lightsOn = scene.step === "end";
  let lightsOnAt = -99;
  let lampOnAt = -99;
  let onRoofAt = -99;
  /** The floors whose own lamp the person has had on. */
  const visited = new Set<number>();
  /** When each bot of the crew, and each box, dropped in. */
  const crewCameAt = new Map<string, number>();
  const boxesCameAt: number[] = [];
  const light = Array.from({ length: FLOOR_COUNT }, () => NIGHT_LIGHT);
  let signLight = 0;
  let signGlow = 1;

  const bot = { x: LIFT_X, y: floorLevel(0), floor: 0, walking: false };
  /**
   * How far the ceiling of the room in view is up, from 0 to 1. At 1 its wall
   * reaches the top of the page, and the page hangs its picture on it.
   */
  let rise = 0;

  /** The words of the step in view. */
  let words: HTMLElement | null = null;
  let width = 0;
  let height = 0;
  let density = 1;
  let narrow = false;
  let floorBox = { middle: 0, bottom: 0, height: 0 };
  /** Nothing eases into place: the first frame, and after a resize. */
  let settle = true;
  const camera: Camera = { x: 116, y: 440, scale: 0.8 };
  let anchor = { x: 0, y: 0 };

  const still = (): boolean => calm || settle;

  // ------------------------------------------------------------- the world

  function drawBot(
    place: { readonly x: number; readonly feet: number; readonly cell: number },
    look: ChatAppearance,
    expression: MascotExpression,
    moves: { readonly phase: number; readonly hops: boolean },
  ): void {
    const t = clock;
    const size = MASCOT_CELLS * place.cell;
    const breath = Math.sin(t * 2.2 + moves.phase) > 0.55 ? 1 : 0;
    const awake = expression === "away" ? 0 : breath;
    const lift = moves.hops ? Math.abs(Math.sin(t * 11)) * 4 : awake;
    world.imageSmoothingEnabled = false;
    fill(
      world,
      [place.x - size * 0.42, place.feet - 1, Math.round(size * 0.84), 2],
      "#0005",
    );
    world.drawImage(
      mascot(look, expression, Math.floor(t * 1.7 + moves.phase)),
      Math.round(place.x - size / 2),
      Math.round(place.feet - size - lift),
      size,
      size,
    );
  }

  /** The room in view stands still until its light sets it going. */
  function roomTime(floor: number): number {
    if (roomOf(scene.step) !== floor) return clock;
    if (!scene.lamp) return 0;
    if (calm) return CALM_TIME;
    return clock - lampOnAt;
  }

  function heavyWork(): HeavyWork {
    if (scene.step !== FLOOR.sandboxes) return "running";
    return scene.sent ? "sending" : "waiting";
  }

  /** Who stands on a floor: on the first one, the person's own agents. */
  function residentsOf(floor: number, inSetup: boolean): readonly Resident[] {
    if (inSetup) return [];
    if (floor > 0 || scene.crew.length === 0) return RESIDENTS[floor];
    return scene.crew
      .slice(0, CREW_ON_THE_BENCH)
      .map((look, i) => [...CREW_AT[i], look] as const);
  }

  /** The bots the person's own agents brought in, each dropping to its place. */
  function drawCrew(): void {
    // The boxes need the room of the ones on the floor.
    const room = scene.step === "work" ? CREW_ON_THE_BENCH : CREW_AT.length;
    scene.crew.slice(0, room).forEach((look, i) => {
      const [x, up] = CREW_AT[i];
      const since = clock - (crewCameAt.get(crewKey(look)) ?? -99);
      const fall = calm ? 0 : 1 - easeOut(since / DROP_SECONDS);
      if (fall === 1) return;
      drawBot(
        { x, feet: ROOM_HEIGHT - up - Math.round(fall * 70), cell: 2 },
        look,
        "working",
        { phase: i * 1.3, hops: fall > 0.05 },
      );
    });
    if (scene.step !== "work") return;
    drawBoxes(
      world,
      boxesCameAt.map((at) =>
        calm ? 1 : easeOut((clock - at) / DROP_SECONDS),
      ),
    );
  }

  function drawFloor(floor: number): void {
    world.save();
    world.translate(0, floorTop(floor));
    // The environment floor papers its own wall behind its furniture.
    if (floor !== FLOOR.environments)
      world.drawImage(rooms[floor].canvas, 0, 0);
    const inView = roomOf(scene.step) === floor;
    const awake = inView ? scene.lamp : lightsOn || visited.has(floor);
    // The light on the switchboard's floor finds Slack on the line.
    let caller: Caller = "each";
    if (inView) caller = scene.lamp ? "slack" : "nobody";
    drawBehind(
      world,
      floor,
      {
        furniture: rooms[FLOOR.environments].canvas,
        caller,
        opening: scene.opening,
        lit: awake,
        work: heavyWork(),
      },
      roomTime(floor),
    );
    const lamp = CEILING_LAMPS[floor];
    const raised = floor === bot.floor && rise > 0.05;
    if (lamp !== null && !raised) lampAt(world, lamp[0], lamp[1]);
    const inSetup = floor === 0 && isSetupStep(scene.step);
    if (inSetup) drawCrew();
    residentsOf(floor, inSetup).forEach(([x, up, look], i) => {
      drawBot(
        { x, feet: ROOM_HEIGHT - up, cell: 2 },
        look,
        awake ? "working" : "away",
        { phase: i * 1.3 + floor, hops: false },
      );
    });
    world.restore();
  }

  /** The top of the room in view, in the world's own height. */
  function roomTop(): number {
    const top = floorTop(bot.floor);
    if (bot.floor === FLOOR_COUNT - 1) return top;
    const pageTop = clamp(camera.y - anchor.y / camera.scale, 0, top);
    return top - rise * (top - pageTop);
  }

  /** The wall over the room in view, up to where its ceiling has got to. */
  function drawRaisedWall(): void {
    const wall = walls[bot.floor];
    const top = Math.floor(roomTop());
    // Over the shadow a room has under its usual ceiling.
    const bottom = floorTop(bot.floor) + (bot.floor === 0 ? 0 : 3);
    if (wall === null || rise < 0.01) return;
    world.save();
    world.beginPath();
    world.rect(0, top, ROOM_WIDTH, bottom - top);
    world.clip();
    for (
      let y = bottom - WALL_HEIGHT;
      y > top - WALL_HEIGHT;
      y -= WALL_HEIGHT
    ) {
      world.drawImage(wall.canvas, 0, y);
    }
    fill(world, [0, top, ROOM_WIDTH, 2], "#0b1214");
    world.restore();
  }

  function drawLift(): void {
    const y = bot.y;
    const rope = Math.max(0, y - 44 - SKY_HEIGHT - 50);
    // A floor's words are over the shaft.
    if (roomOf(scene.step) === null) {
      fill(world, [LIFT_X - 1, SKY_HEIGHT + 50, 1, rope], "#55666d");
      fill(world, [LIFT_X + 1, SKY_HEIGHT + 50, 1, rope], "#55666d");
    }
    fill(world, [LIFT_X - 20, y - 44, 40, 44], "#c98f4a");
    fill(world, [LIFT_X - 18, y - 42, 36, 40], "#7a4d38");
    fill(world, [LIFT_X - 18, y - 42, 36, 3], "#ffe9b8");
    fill(world, [LIFT_X - 18, y - 14, 36, 1], "#c98f4a");
    fill(world, [LIFT_X - 20, y - 2, 40, 2], "#e8b865");
  }

  function signColor(): string {
    if (signLight > 0.5) return "#d9fbff";
    return signLight > 0.2 ? "#6fa3ae" : "#35535b";
  }

  /** Whether the page hangs what moved on the scaffold (`.whats-new-board`). */
  const pageHangsBoard = (): boolean =>
    !scene.making && width >= 1000 && height >= 600 && width / height >= 1.25;

  /**
   * The bot being dressed, large, on the scaffold under the sign, or the
   * person's own.
   */
  function drawBillboard(): void {
    fill(world, [116, SKY_HEIGHT - 24, 130, 70], "#c98f4a");
    fill(world, [116, SKY_HEIGHT - 24, 130, 1], "#f0bd74");
    fill(world, [118, SKY_HEIGHT - 22, 126, 66], "#16303a");
    fill(world, [118, SKY_HEIGHT + 30, 126, 14], "#1f4450");
    const looks = scene.friends.length > 0 ? scene.friends : [scene.look];
    looks.forEach((look, i) => {
      const x = 181 + (i - (looks.length - 1) / 2) * 58;
      const place = { x, feet: SKY_HEIGHT + 38, cell: 5 };
      drawBot(place, look, "working", { phase: i, hops: false });
    });
  }

  /** The person's own bots step out of the lift, the farther one first. */
  function friendAt(i: number): number {
    if (calm) return FRIENDS_AT[i];
    const since = clock - onRoofAt - FRIENDS_STEP_OUT - i * 0.9;
    return clamp(LIFT_X + since * 80, LIFT_X, FRIENDS_AT[i]);
  }

  function drawWorld(): void {
    world.clearRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    world.drawImage(shell.canvas, 0, 0);
    world.save();
    world.translate(LEFT, 0);
    const bySign = scene.step === "end";
    if (roomOf(scene.step) === null) {
      drawScaffold(world);
      if (bySign && !pageHangsBoard()) drawBillboard();
      for (const [x, y] of SIGNS[scene.opening]) {
        fill(world, [x, y, 8, 8], signColor());
      }
    }
    for (let floor = 0; floor < FLOOR_COUNT; floor++) drawFloor(floor);
    drawLift();
    const onStep = clamp((bot.x - 104) / 36, 0, 1) * STEPS_UP[bot.floor];
    const drawOwnBot = (feet: number): void =>
      drawBot({ x: bot.x, feet, cell: 3 }, scene.look, "working", {
        phase: 0,
        hops: bot.walking && Math.abs(bot.x - LIFT_X) > 1,
      });
    if (!bySign) drawOwnBot(bot.y - onStep);
    for (let floor = 0; floor < FLOOR_COUNT; floor++) {
      world.save();
      world.translate(0, floorTop(floor));
      drawInFront(world, floor, roomTime(floor));
      world.restore();
    }
    drawRaisedWall();
    // Under the sign it stands in front of everything.
    if (bySign) {
      // On its way to its sandbox it passes behind the person's own.
      drawOwnBot(bot.y - STEPS_UP[FLOOR_COUNT - 1]);
      scene.friends.forEach((look, i) => {
        const x = friendAt(i);
        const place = { x, feet: bot.y, cell: 3 };
        const hops = x < FRIENDS_AT[i];
        if (x > LIFT_X) drawBot(place, look, "working", { phase: 1 + i, hops });
      });
    }
    drawBot(
      { x: ((clock * 13) % 620) - 170, feet: groundLevel() + 3, cell: 2 },
      STREET_CAT,
      "working",
      { phase: 2, hops: !calm },
    );
    world.restore();
  }

  // -------------------------------------------------------------- the page

  const toX = (x: number): number => (x - camera.x) * camera.scale + anchor.x;
  const toY = (y: number): number => (y - camera.y) * camera.scale + anchor.y;

  function glow(
    { x, y, radius }: { x: number; y: number; radius: number },
    rgb: string,
    strength: number,
  ): void {
    if (strength <= 0.004) return;
    const shade = out.createRadialGradient(x, y, 0, x, y, radius);
    shade.addColorStop(0, `rgba(${rgb},${strength})`);
    shade.addColorStop(0.45, `rgba(${rgb},${strength * 0.35})`);
    shade.addColorStop(1, `rgba(${rgb},0)`);
    out.fillStyle = shade;
    out.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  function paintSky(): void {
    const sky = out.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, "#07141c");
    sky.addColorStop(0.6, "#0d2a33");
    sky.addColorStop(1, "#1b4650");
    out.fillStyle = sky;
    out.fillRect(0, 0, width, height);
    if (drawable(photo)) {
      const scale =
        Math.max(width / photo.naturalWidth, height / photo.naturalHeight) *
        1.25;
      const wide = photo.naturalWidth * scale;
      const tall = photo.naturalHeight * scale;
      out.globalAlpha = 0.42 + 0.16 * signLight;
      out.imageSmoothingEnabled = true;
      out.drawImage(
        photo,
        width * 0.5 - wide * 0.5,
        height * 0.42 - tall * 0.5 - (camera.y - 425) * 0.12,
        wide,
        tall,
      );
      out.globalAlpha = 1;
    }
    for (const star of stars) {
      const shine =
        0.25 + 0.45 * Math.abs(Math.sin(clock * 0.6 + star.phase * 9));
      const size = star.phase > 0.85 ? 2 : 1;
      out.fillStyle = `rgba(220,250,255,${shine})`;
      out.fillRect(
        star.x * width,
        star.y * height - (camera.y - 425) * 0.05,
        size,
        size,
      );
    }
  }

  function paintStreet(): void {
    const scale = camera.scale;
    const base = toY(groundLevel());
    out.imageSmoothingEnabled = false;
    skylines.forEach((row, i) => {
      const size = Math.max(1.2, scale * (0.8 + i * 0.35));
      const y = Math.min(
        base,
        height + 40 + (base - height) * (0.32 + i * 0.2),
      );
      out.drawImage(
        row.canvas,
        width / 2 - 750 * size,
        y - 260 * size,
        1500 * size,
        260 * size,
      );
    });
    out.fillStyle = "#5a6a6e";
    out.fillRect(0, base, width, 4 * scale);
    out.fillStyle = "#8ba0a5";
    out.fillRect(0, base, width, scale);
    out.fillStyle = "#141d20";
    out.fillRect(0, base + 4 * scale, width, Math.max(0, height - base));
    out.imageSmoothingEnabled = scale * density < 1.8;
    out.drawImage(
      world.canvas,
      toX(-LEFT),
      toY(0),
      WORLD_WIDTH * scale,
      WORLD_HEIGHT * scale,
    );
    out.fillStyle = "#3f4a45";
    const dash = 34 * scale;
    for (let x = (toX(0) % dash) - dash; x < width; x += dash) {
      out.fillRect(x, base + 20 * scale, 16 * scale, 2 * scale);
    }
  }

  /** The services' own marks, drawn in the page's resolution to stay sharp. */
  function paintServiceMarks(here: number | null): void {
    // Behind the raised wall of a room below.
    if (here !== null && here < FLOOR.connectors) return;
    TOUR_SERVICES.forEach((_service, i) => {
      const mark = marks[i];
      if (!drawable(mark)) return;
      const [x, y] = socketAt(i);
      const scale =
        Math.min(20 / mark.naturalWidth, 12 / mark.naturalHeight) *
        camera.scale;
      const wide = mark.naturalWidth * scale;
      const tall = mark.naturalHeight * scale;
      out.imageSmoothingEnabled = true;
      out.drawImage(
        mark,
        toX(x + 15) - wide / 2,
        toY(floorTop(FLOOR.connectors) + y + 9) - tall / 2,
        wide,
        tall,
      );
    });
  }

  /** Darkens every floor that is unlit or not the one in view. */
  function paintDark(here: number | null): void {
    const scale = camera.scale;
    const roof = FLOOR_COUNT - 1;
    const left = toX(-56);
    const wide = 344 * scale;
    out.save();
    if (here !== null && here !== roof) {
      const top = toY(roomTop());
      const tall = toY(floorTop(here) + FLOOR_HEIGHT) - top;
      out.fillStyle = darkness(DARK * (1 - light[here]));
      out.fillRect(left, top, wide, tall);
      // Everything around the room in view is out of sight.
      out.beginPath();
      out.rect(0, 0, width, height);
      out.rect(left, top, wide, tall);
      out.clip("evenodd");
      out.fillStyle = darkness(0.9);
      out.fillRect(0, 0, width, Math.max(0, toY(floorTop(roof - 1))));
    }
    if (here === null) {
      // The lift is always lit, with the bot in it.
      out.beginPath();
      out.rect(0, 0, width, height);
      out.rect(toX(LIFT_X - 18), toY(bot.y - 42), 36 * scale, 40 * scale);
      out.clip("evenodd");
    }
    for (let floor = 0; floor < FLOOR_COUNT; floor++) {
      const inSight = here === null || here === floor;
      if (floor === here && floor !== roof) continue;
      const dark = inSight ? DARK * (1 - light[floor]) : 1;
      if (floor === roof) {
        out.fillStyle = darkness(dark * 0.75);
        out.fillRect(
          toX(0),
          toY(floorTop(floor) + 82),
          ROOM_WIDTH * scale,
          30 * scale,
        );
        out.fillRect(
          toX(-58),
          toY(floorTop(floor) + 40),
          58 * scale,
          72 * scale,
        );
      } else {
        out.fillStyle = darkness(dark);
        out.fillRect(left, toY(floorTop(floor)), wide, FLOOR_HEIGHT * scale);
      }
    }
    out.restore();
  }

  function paintLamps(here: number | null): void {
    const scale = camera.scale;
    for (let floor = 0; floor < FLOOR_COUNT; floor++) {
      const top = floorTop(floor);
      if (here !== null && here !== floor) continue;
      for (const [x, y, radius, rgb] of LAMPS[floor]) {
        glow(
          { x: toX(x), y: toY(top + y), radius: radius * scale },
          rgb,
          0.3 * light[floor],
        );
      }
    }
    if (here !== null) {
      // The page's own lamp, over its picture.
      glow(
        { x: floorBox.middle, y: height * 0.06, radius: height * 0.8 },
        "255,205,130",
        0.4 * rise * clamp((light[here] - LAMP_OFF_LIGHT) * 1.4, 0, 1),
      );
    }
    glow(
      { x: toX(LIFT_X), y: toY(bot.y - 30), radius: 46 * scale },
      "255,205,130",
      0.34,
    );
    glow(
      { x: toX(324), y: toY(floorTop(0) + 40), radius: 70 * scale },
      "255,215,140",
      0.3,
    );
    if (signLight > 0) {
      const y = toY(SKY_HEIGHT - 60);
      const spill =
        signLight * signGlow * (scene.making ? SIGN_OVER_THE_BILLBOARD : 1);
      glow(
        { x: toX(180), y, radius: 150 * scale },
        "110,225,240",
        0.42 * spill,
      );
      glow({ x: toX(180), y, radius: 70 * scale }, "200,250,255", 0.3 * spill);
    }
  }

  function paint(): void {
    const here = roomOf(scene.step) === null ? null : bot.floor;
    out.setTransform(density, 0, 0, density, 0, 0);
    out.globalCompositeOperation = "source-over";
    paintSky();
    paintStreet();
    paintServiceMarks(here);
    paintDark(here);
    out.globalCompositeOperation = "lighter";
    paintLamps(here);
    out.globalCompositeOperation = "source-over";
    drawConfetti(out, clock - burstAt, { toX, toY, scale: camera.scale });
  }

  // ---------------------------------------------------------------- moving

  /** The last screen is on the roof, under the sign. */
  function goalFloor(): number {
    if (scene.step === "intro") return 0;
    return roomOf(scene.step) ?? FLOOR_COUNT - 1;
  }

  function goalStop(): number {
    if (scene.step === "work") return STOP_BY_THE_BOXES;
    if (scene.step === FLOOR.sandboxes) return STOP_BY_THE_LAPTOP;
    return STOPS[goalFloor()];
  }

  /** The ceiling goes up once the bot is there, and comes down as it leaves. */
  function raiseCeiling(dt: number): void {
    const there =
      roomOf(scene.step) !== null && bot.y === floorLevel(goalFloor());
    const goal = there ? 1 : 0;
    if (still()) rise = goal;
    else rise += (goal - rise) * Math.min(1, dt * (there ? 5 : 14));
  }

  function rideLift(goal: number, dt: number): void {
    const level = floorLevel(goal);
    bot.walking = true;
    if (bot.x > LIFT_X + 0.5) bot.x = Math.max(LIFT_X, bot.x - 520 * dt);
    else {
      const way = level - bot.y;
      const speed = Math.max(90, Math.min(520, Math.abs(way) * 7));
      bot.y += Math.sign(way) * Math.min(Math.abs(way), speed * dt);
    }
    bot.floor = clamp(
      Math.round((floorLevel(0) - bot.y) / FLOOR_HEIGHT),
      0,
      FLOOR_COUNT - 1,
    );
  }

  function moveBot(dt: number): void {
    const goal = goalFloor();
    const level = floorLevel(goal);
    if (still()) {
      bot.floor = goal;
      bot.y = level;
      bot.x = scene.step === "intro" ? LIFT_X : goalStop();
      bot.walking = false;
      return;
    }
    if (Math.abs(bot.y - level) >= 0.5) {
      rideLift(goal, dt);
      return;
    }
    bot.y = level;
    bot.floor = goal;
    if (scene.step === "intro") {
      bot.walking = false;
      return;
    }
    const way = goalStop() - bot.x;
    bot.walking = Math.abs(way) > 0.5;
    if (bot.walking) {
      bot.x += Math.sign(way) * Math.min(Math.abs(way), 210 * dt);
    }
  }

  function litLevel(floor: number, dt: number): number {
    const inView = roomOf(scene.step) === floor;
    const since = inView ? clock - lampOnAt : clock - lightsOnAt - floor * 0.2;
    const lit = inView
      ? scene.lamp
      : visited.has(floor) || (lightsOn && since > 0);
    const unlit = inView ? LAMP_OFF_LIGHT : NIGHT_LIGHT;
    const goal = lit ? 1 : unlit;
    if (still()) return goal;
    // Tubes flicker for half a second as they come on.
    if (lit && since >= 0 && since < 0.5 && light[floor] < 0.95)
      return Math.sin(since * 60) > -0.2 ? 0.5 + since : unlit;
    return light[floor] + (goal - light[floor]) * Math.min(1, dt * 7);
  }

  /** The sign is kept for the start and the end, off behind the floors. */
  function signLevel(): number {
    if (!lightsOn || roomOf(scene.step) !== null) return 0;
    const since = clock - lightsOnAt - 1.1;
    if (still() || since >= 0.7) return 1;
    if (since < 0) return 0;
    return Math.sin(since * 47) > 0 ? 0.9 : 0.1;
  }

  function cameraTarget(): CameraTarget {
    if (roomOf(scene.step) !== null) {
      const scale = floorBox.height / GROUND_HEIGHT;
      return {
        // A phone shows a room from wall to wall.
        scale: narrow
          ? width / ROOM_WIDTH
          : Math.ceil(scale * density) / density,
        x: ROOM_WIDTH / 2,
        y: bot.y,
        pageX: floorBox.middle,
        pageY: floorBox.bottom,
      };
    }
    if (scene.step === "end") {
      return {
        scale: height / (narrow ? 640 : 250),
        x: narrow ? 172 : 156,
        y: 162,
        pageX: width * (narrow ? 0.5 : 0.7),
        pageY: height * (narrow ? 0.19 : 0.6),
      };
    }
    const whole = { x: 116, y: 455, pageX: width / 2 };
    if (!narrow) {
      return {
        ...whole,
        scale: (height * 0.94) / 800,
        pageX: width * 0.7,
        pageY: height * 0.5,
      };
    }
    // Without words under it, the lit building has a phone's whole screen.
    return scene.step === "intro"
      ? { ...whole, scale: (height * 0.58) / 800, pageY: height * 0.35 }
      : { ...whole, scale: (height * 0.86) / 800, pageY: height * 0.54 };
  }

  function moveCamera(dt: number): void {
    const goal = cameraTarget();
    if (still()) {
      anchor = { x: goal.pageX, y: goal.pageY };
      camera.x = goal.x;
      camera.y = goal.y;
      camera.scale = goal.scale;
      return;
    }
    const ease = 1 - Math.exp(-dt * 3.6);
    anchor = {
      x: anchor.x + (goal.pageX - anchor.x) * ease,
      y: anchor.y + (goal.pageY - anchor.y) * ease,
    };
    camera.x += (goal.x - camera.x) * ease;
    camera.y += (goal.y - camera.y) * (1 - Math.exp(-dt * 6));
    camera.scale = Math.exp(
      Math.log(camera.scale) +
        (Math.log(goal.scale) - Math.log(camera.scale)) * ease,
    );
    if (Math.abs(camera.scale - goal.scale) < 0.004) camera.scale = goal.scale;
  }

  // ------------------------------------------------------------------ loop

  function measureGround(): void {
    const box = canvas.getBoundingClientRect();
    const floor = ground.getBoundingClientRect();
    // A phone has the words under the room, and some steps have more of them.
    const bottom =
      narrow && words !== null
        ? Math.min(floor.bottom, words.getBoundingClientRect().top)
        : floor.bottom;
    floorBox = {
      middle: floor.left + floor.width / 2 - box.left,
      bottom: bottom - box.top,
      height: floor.height,
    };
    stale = true;
  }

  /** Each step has its own words, which can also change while it is in view. */
  function followWords(): void {
    reworded.disconnect();
    words =
      ground
        .closest(".whats-new")
        ?.querySelector<HTMLElement>(".whats-new-copy-floor") ?? null;
    if (words !== null) reworded.observe(words);
    measureGround();
  }

  function measure(): void {
    const box = canvas.getBoundingClientRect();
    width = box.width;
    height = box.height;
    narrow = width < NARROW_STAGE_WIDTH;
    measureGround();
    density = Math.min(window.devicePixelRatio, 2);
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    settle = true;
  }

  /** An agent switched off and on again drops in again. */
  function letCrewIn(past: TourScene, next: TourScene): void {
    const wereIn = new Set(past.crew.map(crewKey));
    for (const key of next.crew.map(crewKey)) {
      if (!wereIn.has(key)) crewCameAt.set(key, clock);
    }
  }

  /** The boxes are carried in as the person gets there. */
  function carryBoxesIn(past: TourScene, next: TourScene): void {
    if (next.step === "work" && past.step !== "work") boxesCameAt.length = 0;
    const count = Math.min(next.boxes, BOXES);
    for (let i = boxesCameAt.length; i < count; i++) {
      boxesCameAt.push(clock + (i % 5) * 0.09);
    }
    boxesCameAt.length = count;
  }

  let last = performance.now();
  let request = 0;
  function frame(now: number): void {
    request = requestAnimationFrame(frame);
    // Slow frames take longer steps, so that the room is there with its words.
    const dt = clamp((now - last) / 1000, 0, 0.2);
    last = now;
    if (width === 0 || height === 0 || (calm && !stale)) return;
    stale = false;
    if (!calm) clock += dt;
    moveBot(dt);
    raiseCeiling(dt);
    for (let floor = 0; floor < FLOOR_COUNT; floor++) {
      light[floor] = litLevel(floor, dt);
    }
    signLight = signLevel();
    if (dressing) {
      signGlow = still()
        ? GLOW_DIMMED
        : Math.max(GLOW_DIMMED, signGlow - dt * 2);
    }
    moveCamera(dt);
    settle = false;
    drawWorld();
    paint();
  }

  const reworded = new ResizeObserver(measureGround);
  const resized = new ResizeObserver(measure);
  resized.observe(canvas);
  resized.observe(ground);
  measure();
  followWords();
  request = requestAnimationFrame(frame);

  return {
    show: (next) => {
      const past = scene;
      scene = next;
      stale = true;
      const again = next.round !== past.round;
      if (next.lamp && (again || !past.lamp)) lampOnAt = clock;
      const lit = next.lamp ? roomOf(next.step) : null;
      if (lit !== null) visited.add(lit);
      if (next.look !== past.look) dressing = true;
      letCrewIn(past, next);
      carryBoxesIn(past, next);
      if (past.step === next.step) return;
      followWords();
      if ((next.step === "lighting" || next.step === "end") && !lightsOn) {
        lightsOn = true;
        lightsOnAt = clock;
      }
      if (next.step === "end") onRoofAt = clock;
      // Only the first time there.
      if (next.step === "end" && !calm && burstAt < 0) burstAt = clock + 0.7;
    },
    dispose: () => {
      cancelAnimationFrame(request);
      resized.disconnect();
      reworded.disconnect();
    },
  };
}

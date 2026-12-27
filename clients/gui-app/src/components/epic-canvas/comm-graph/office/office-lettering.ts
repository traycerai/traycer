/**
 * THE SIGNS AND STOREY NAMES OF ONE FRAME, as the canvas paints them: how each is
 * set, which gives way where two want the same pixels, and which is left out.
 *
 * Apart from the canvas component so that a test can letter a whole office with
 * the very code that draws it, and see what was left out for want of room.
 */
import {
  drawOfficeSprite,
  officeSpriteSize,
  type OfficePalette,
} from "@/lib/comm-graph/office/office-pixel-art";
import {
  OFFICE_SIGN_FONT_PX,
  OFFICE_SIGN_LETTER_SPACING_EM,
  OFFICE_SIGN_MONOSPACE_STACK,
  OFFICE_SIGN_NARROW_PLATE_MAX_CHARS,
  OFFICE_SIGN_PADDING_X,
  OFFICE_SIGN_PADDING_Y,
  OFFICE_SIGN_PLATE_MAX_CHARS,
  officeSignCenterX,
  type OfficePlateMeasure,
  type OfficeFloorSignToDraw,
  type OfficeSignToDraw,
} from "@/lib/comm-graph/office/office-signs";
import {
  officeScreenLabelBaseline,
  officeScreenLabelBox,
  officeScreenLabelLineHeight,
  OFFICE_LABEL_FIXED,
  OFFICE_LABEL_FONT_PX,
  OFFICE_LABEL_HALO_PX,
  placeOfficeLabel,
  type OfficeLabelShift,
  type OfficeLabelSpace,
} from "@/components/epic-canvas/comm-graph/office/office-label-space";
import {
  OFFICE_CHARACTER_HEIGHT,
  OFFICE_TILE,
  type OfficeLod,
  type OfficePoint,
  type OfficeSign,
  type OfficeSignKind,
  type OfficeSpriteName,
  type OfficeTheme,
} from "@/lib/comm-graph/office/office-types";

/**
 * The office's own small face. Taken from the label space rather than declared
 * here, because the box a label reserves is built from it and a second copy of
 * the number would be a copy that drifts.
 */
export const LABEL_FONT_PX = OFFICE_LABEL_FONT_PX;

/** The name-tag font, prebuilt: the width cache keys on text alone only
 * because this never varies. */
export const LABEL_FONT = `${LABEL_FONT_PX}px ${OFFICE_SIGN_MONOSPACE_STACK}`;

const SIGN_PLATE_RADIUS = 3;

/** What a plate as wide as it may be still keeps clear beside its letters. */
const SIGN_PLATE_EDGE_PX = 1;

/**
 * How solid a sign's plate is against the floor under it. See
 * {@link drawSignPlate}: enough to carry bold uppercase, little enough that
 * the art it sits on is still there.
 */
const SIGN_PLATE_FILL_ALPHA = 0.55;

/**
 * The gap between the ward's beacon and the plate below it, in screen pixels.
 *
 * ONE PIXEL, and it used to be the plate's own OUTLINE that asked for it: the
 * plate stroked at `lineWidth = 1` centred on the box's path, so its ink
 * reached half a pixel above `top` and a lamp flush to that edge had its bottom
 * row grazed at every zoom. That stroke is gone (see {@link drawSignPlate} -
 * an outline is what made a plate read as a panel over the art), so nothing
 * reaches above `top` any more.
 *
 * The gap stays anyway, and on its own terms: a lamp sitting flush on a filled
 * box reads as part of the box. One pixel is what separates the two, and it is
 * the property the seam case measures - "the beacon is clear of the plate" -
 * which should not quietly become true-by-accident because the thing it was
 * clearing was removed.
 */
const SIREN_PLATE_GAP_PX = 1;

/** Baseline of a sign's name, measured down from the sign sprite's own top. */
const SIGN_LABEL_BASELINE = 11;

/**
 * The air between a floating sign's plate and what stands on the room's first
 * row.
 *
 * Two pixels rather than the beacon's one ({@link SIREN_PLATE_GAP_PX}): a
 * beacon is fixed to the plate it sits on and reads as one object with it, so
 * it wants the tightest seam that still shows a seam. This gap separates two
 * things that are NOT one object - lettering, and whatever agent or fixture
 * happens to be standing under it - and at one pixel the plate's backing reads
 * as resting on a head rather than hanging above it.
 */
const FLOATING_SIGN_GAP_PX = 2;

/**
 * How far above its own tile a standing figure reaches, in WORLD pixels.
 *
 * A character stands with its feet on the tile's bottom edge and is taller
 * than the tile, so the difference is head-room that hangs over the row above
 * - and a floating sign clearing only the TILE grazed the hair of whoever was
 * in the room's first bed. It scales with the camera, unlike the plate's own
 * backing, which is why it is applied in world space and the gap above is not.
 */
const FIGURE_OVERHANG = OFFICE_CHARACTER_HEIGHT - OFFICE_TILE;

const SIGN_WIDTH_TILES = 2;

/** A plate's own height on screen, fixed at every zoom. */
const SIGN_PLATE_HEIGHT_PX = OFFICE_SIGN_FONT_PX + OFFICE_SIGN_PADDING_Y * 2;

/**
 * How far a plate with no board under it may climb to get out of the way.
 *
 * UP, because a floating plate hangs in the air over a room whose own first
 * row it was already lifted clear of - the air is the only direction with
 * nothing in it. A plate's height rather than a line of text, so two stacked
 * plates sit flush the way a plate and its claim line do, and two attempts
 * because a third would float a room's name three plates clear of the room,
 * by which point it names the air rather than anything under it.
 *
 * A LIFTED PLATE USUALLY LOSES ITS CLAIM LINE, and that is the trade rather
 * than an oversight: the claim hangs FIXED one plate below its own, which is
 * precisely the box that forced the lift, so it finds that box taken and is
 * dropped. A room keeps its name and gives up whose room it is - the right
 * way round, since the name is the thing a reader is scanning for.
 */
const FLOATING_SIGN_LIFT = { dy: -SIGN_PLATE_HEIGHT_PX, max: 2 } as const;

/**
 * How far a plate and the head's board give way: the count they report stands
 * nowhere else.
 *
 * A plate hangs at the first desk of its people, which can be right above the sign
 * of a civic room. Its letters are in the lower half of its plaque, and a line
 * further up they are in the upper half. The head's board is eight tiles wide and
 * hangs on the wall that the plates and boards of its storey hang on. One line is
 * enough: it is on the boards' line, and the plates hang below that.
 */
const WALL_COUNT_LIFT = { dy: -SIGN_PLATE_HEIGHT_PX, max: 1 } as const;

/** The same escape for a storey's name, in the face that name is set in. */
const FLOOR_SIGN_LIFT = {
  dy: -officeScreenLabelLineHeight(LABEL_FONT_PX),
  max: 2,
} as const;

export interface OfficeCamera {
  x: number;
  y: number;
  zoom: number;
}

/**
 * Screen-space text with a one-pixel backing behind it.
 *
 * The floor's own colors are arbitrary (a character's shirt may land on the
 * foreground color), so a name is outlined rather than trusted to contrast
 * with whatever it happens to sit on. The backing's colour is the CALLER's,
 * because it has to contrast with the text rather than with the floor.
 *
 * THE OUTLINE IS INK THE LAYOUT HAS TO KNOW ABOUT, so its reach is
 * {@link OFFICE_LABEL_HALO_PX} rather than a literal here: the box every
 * caller reserves is built from the same constant, and an outline painted
 * past a box that did not account for it is the overlap this pass exists to
 * prevent, one pixel at a time.
 */
const LABEL_BACKING_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [-OFFICE_LABEL_HALO_PX, 0],
  [OFFICE_LABEL_HALO_PX, 0],
  [0, -OFFICE_LABEL_HALO_PX],
  [0, OFFICE_LABEL_HALO_PX],
];

export function drawScreenLabel(
  ctx: CanvasRenderingContext2D,
  label: {
    readonly text: string;
    readonly screenX: number;
    readonly screenY: number;
    readonly fontPx: number;
    readonly color: string;
    /** Sits behind the glyphs; must contrast with `color`, not with the floor. */
    readonly backing: string;
    readonly alpha: number;
  },
): void {
  const { alpha, backing, color, fontPx, screenX, screenY, text } = label;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `${fontPx}px ${OFFICE_SIGN_MONOSPACE_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = backing;
  for (const [dx, dy] of LABEL_BACKING_OFFSETS) {
    ctx.fillText(text, screenX + dx, screenY + dy);
  }
  ctx.fillStyle = color;
  ctx.fillText(text, screenX, screenY);
  ctx.restore();
}

/**
 * A floor's name over its stairwell. Only drawn when the building has more
 * than one floor: with a single host the building IS the epic, and a sign over
 * it would label the obvious.
 *
 * THE FIRST LETTERING ON THE FLOOR TO CLAIM ITS PIXELS. It goes down before
 * any signage or name tag because it is the label a reader orients by - which
 * building am I looking at - and there is one of it per host, against a
 * hundred plates and however many tags the viewport holds. It is also
 * lettering on bare floor rather than on a board, so unlike a wall plate it
 * may lift a line out of a neighbour's way before it gives up.
 */
export function drawFloorSigns(args: {
  readonly ctx: CanvasRenderingContext2D;
  readonly camera: OfficeCamera;
  readonly signs: ReadonlyArray<OfficeFloorSignToDraw>;
  readonly color: string;
  readonly backing: string;
  readonly space: OfficeLabelSpace;
}): void {
  const { backing, camera, color, ctx, signs, space } = args;
  ctx.save();
  ctx.font = LABEL_FONT;
  for (const entry of signs) {
    const screenX = entry.anchor.x * camera.zoom + camera.x;
    const screenY = entry.anchor.y * camera.zoom + camera.y - 2;
    const box = placeOfficeLabel(
      space,
      officeScreenLabelBox({
        centerX: screenX,
        baselineY: screenY,
        width: measuredWidth(ctx, entry.text),
        fontPx: LABEL_FONT_PX,
      }),
      FLOOR_SIGN_LIFT,
    );
    if (box === null) continue;
    drawScreenLabel(ctx, {
      text: entry.text,
      screenX,
      screenY: officeScreenLabelBaseline(box),
      fontPx: LABEL_FONT_PX,
      color,
      backing,
      alpha: 1,
    });
  }
  ctx.restore();
}

/** Puts the plate's own face on the context. Shared, so measuring matches drawing. */
function applySignPlateFont(ctx: CanvasRenderingContext2D): void {
  ctx.font = `bold ${OFFICE_SIGN_FONT_PX}px ${OFFICE_SIGN_MONOSPACE_STACK}`;
  ctx.letterSpacing = `${OFFICE_SIGN_LETTER_SPACING_EM}em`;
}

/**
 * How wide this text's plate would be, measured in the face it is drawn in.
 *
 * The resolver picks a board's reading by this, so the thing that decides
 * whether a reading fits is the same measurement that lays it out. A count of
 * characters is not a width: tracking, boldness and the fallback stack all
 * move it, and a six-tile board that a character budget called comfortable
 * measured three times the room it was naming.
 */
export function signPlateMeasure(
  ctx: CanvasRenderingContext2D,
): OfficePlateMeasure {
  return (text: string): number => {
    ctx.save();
    applySignPlateFont(ctx);
    const width = ctx.measureText(text).width + OFFICE_SIGN_PADDING_X * 2;
    ctx.restore();
    return width;
  };
}

/** What a plate says, where its text stands, and how wide it may be. */
interface SignPlateLettering {
  readonly text: string;
  readonly screenX: number;
  readonly screenY: number;
  /** See {@link OfficeSignToDraw}. */
  readonly maxWidthPx: number | null;
}

/**
 * THE BOX A PLATE FILLS, in screen pixels.
 *
 * Factored out because two things need it and they must not measure it twice:
 * the plate paints it, and the ward's beacon hangs off its top edge. A second
 * copy of this arithmetic is a copy that drifts, and the drift would be the
 * lamp creeping back under the fill it is meant to sit clear of.
 */
function signPlateBox(
  ctx: CanvasRenderingContext2D,
  plate: SignPlateLettering,
): { left: number; top: number; width: number; height: number } {
  const { maxWidthPx, screenX, screenY, text } = plate;
  const width = Math.min(
    ctx.measureText(text).width + OFFICE_SIGN_PADDING_X * 2,
    maxWidthPx ?? Number.POSITIVE_INFINITY,
  );
  const height = OFFICE_SIGN_FONT_PX + OFFICE_SIGN_PADDING_Y * 2;
  return {
    left: screenX - width / 2,
    top: screenY - OFFICE_SIGN_FONT_PX - OFFICE_SIGN_PADDING_Y,
    width,
    height,
  };
}

/**
 * A room's name on a wall plate.
 *
 * SIGNAGE, not a name tag - and the distinction is the point. Cabin, area and
 * pod names used to be drawn in the same face as an agent's name, so a reader
 * counted "Cafeteria" as another person standing in the room. Uppercase,
 * tracked out, and set on a plate, it reads as a fixture instead. The plate is
 * also its own backing, so the four-offset outline the name tags use would
 * only muddy it.
 */
function drawSignPlate(
  ctx: CanvasRenderingContext2D,
  plate: SignPlateLettering,
  palette: OfficePalette,
): void {
  const { maxWidthPx, screenX, screenY, text } = plate;
  ctx.save();
  applySignPlateFont(ctx);
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const { height, left, top, width } = signPlateBox(ctx, plate);
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(left, top, width, height, SIGN_PLATE_RADIUS);
  } else {
    ctx.rect(left, top, width, height);
  }
  // A WASH, NOT A PANEL - and no outline at all. The plate used to be an
  // opaque `ink` fill inside a 1px `bright` stroke, which is a hard-edged
  // rectangle sitting ON the art rather than lettering ON THE FLOOR. It was
  // called "too prominent" in three views and "the labels
  // completely cover the artwork" in a fourth. The stroke was the worst of it,
  // because an outline reads as a separate object however quiet its fill.
  //
  // The FILL stays, at an alpha the letters can still be read against: what a
  // plate is for is keeping bold uppercase legible over a busy floor, and text
  // alone over pixel art is the unreadable state this box was added to fix.
  // Keeping the letters at full `bright` is the other half of that bargain -
  // the loudness the feedback named is the box, not the lettering.
  ctx.globalAlpha = SIGN_PLATE_FILL_ALPHA;
  ctx.fillStyle = palette.ink;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = palette.bright;
  if (maxWidthPx === null) {
    ctx.fillText(text, screenX, screenY);
  } else {
    // The canvas narrows the letters only where they are wider than this, so
    // the padding gives way before they do.
    ctx.fillText(text, screenX, screenY, width - SIGN_PLATE_EDGE_PX * 2);
  }
  ctx.restore();
}

export function resetScratch<T>(buffer: T[]): T[] {
  buffer.length = 0;
  return buffer;
}

/**
 * Measured text widths, by string.
 *
 * `measureText` shapes the run and allocates a `TextMetrics` for every tag on
 * every frame, and an agent's name does not change width between two frames.
 * The font is a module constant, so the text alone is the whole key. Bounded
 * because a long session can meet a lot of names.
 *
 * THE BOUND IS PER READING, not per agent. A seated tag is fitted to its seat
 * by walking a ladder - the written name, then its clipped readings, then its
 * first word, then its initials - so one agent contributes up to about ten
 * strings rather than one. Every one of them is a string the ladder will ask
 * for again: the CANDIDATES do not move with the camera, only the budget they
 * are measured against does, so after the first couple of frames a zoom
 * gesture is served entirely from here. A bound that a single storey's
 * occupants could exceed would turn that into a fresh shaping run per rung per
 * frame, which is the cost this cache exists to refuse.
 */
const MEASURE_CACHE_LIMIT = 4096;

const measuredWidths = new Map<string, number>();

export function measuredWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
): number {
  const cached = measuredWidths.get(text);
  if (cached !== undefined) return cached;
  const width = ctx.measureText(text).width;
  if (measuredWidths.size >= MEASURE_CACHE_LIMIT) {
    const oldest = measuredWidths.keys().next();
    if (oldest.done !== true) measuredWidths.delete(oldest.value);
  }
  measuredWidths.set(text, width);
  return width;
}

/**
 * The world-space art a sign hangs ON: a two-tile wall board for a cabin or an
 * area, a one-tile plate for a pod. A board sign has none - it is lettering on
 * the storey itself, which the later views hang without furniture.
 */
function signSpriteFor(sign: OfficeSign): "sign" | "pod-plate" | null {
  if (
    sign.kind === "room" ||
    sign.kind === "area" ||
    sign.kind === "host" ||
    // A civic room's sign hangs on its own wall face exactly where an
    // amenity's does, so it hangs on the same board.
    sign.kind === "civic"
  ) {
    return "sign";
  }
  if (sign.kind === "pod" || sign.kind === "plate") return "pod-plate";
  return null;
}

/**
 * How many characters fit across a sign of this width, before the ellipsis.
 *
 * A cabin's sign is two tiles wide and a pod's plate is ONE, so a pod's name
 * gets less room. Both budgets come from `office-signs.ts` and are NOT a copy
 * of them: the resolver picks a board's reading by measuring it against the
 * same two numbers, so that it never offers a rung this cut would take an
 * ellipsis out of - `BULLPEN · 9…` was that disagreement. One number in two
 * files is the drift the shared constants exist to make impossible; only the
 * two-valued step below is the renderer's own.
 */
function signMaxChars(widthTiles: number): number {
  return widthTiles >= SIGN_WIDTH_TILES
    ? OFFICE_SIGN_PLATE_MAX_CHARS
    : OFFICE_SIGN_NARROW_PLATE_MAX_CHARS;
}

function truncateSign(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 1)}…`;
}

/**
 * How far a sign's art reaches ABOVE its own tile.
 *
 * A sprite-space constant, so it is added to the PROJECTED top of the tile
 * rather than recomputed from an unprojected row - the same treatment the
 * overlay's clock face gets, and the reason signs now land on their cabins
 * under an isometric projector instead of beside them.
 */
function signArtOverhang(name: OfficeSpriteName): number {
  return OFFICE_TILE - officeSpriteSize({ name }).height;
}

/**
 * The two frames of the ward's beacon, in the order the resolver numbers them.
 *
 * The resolver says WHICH frame and this says what that frame is drawn from:
 * the cadence is a rule about occupancy and a clock, and the art is a pair of
 * pixel maps, so neither module needs to know the other's half.
 */
const SIREN_FRAME_SPRITES: readonly [OfficeSpriteName, OfficeSpriteName] = [
  "siren-light",
  "siren-light-b",
];

/**
 * WHERE A SIGN'S BOARD HANGS, in sprite space.
 *
 * At the sign's own tile for every sign that is two tiles wide, which is every
 * one of them but a civic room's: a cabin, an area and a host sign are all
 * `SIGN_WIDTH_TILES` across and the board fills them.
 *
 * A CIVIC SIGN IS AS WIDE AS ITS ROOM - seven tiles for a Floor lounge, twenty
 * for a Towers dispensary - because that width is what its reading is fitted
 * to, and the lettering is centred on it (`officeSignCenterX`). A board left
 * at the tile would then sit three tiles left of its own words. So the board
 * follows the words: the art is centred under the text it backs, exactly as it
 * is for the two-tile signs where the two coincide.
 */
function signBoardX(entry: OfficeSignToDraw, name: OfficeSpriteName): number {
  if (entry.sign.kind !== "civic") return entry.anchor.x;
  return officeSignCenterX(entry) - officeSpriteSize({ name }).width / 2;
}

/**
 * WHERE THE BEACON HANGS: on the PLATE's top edge, at its right end, in screen
 * pixels.
 *
 * It used to hang off the board, in world space, and that was wrong in two
 * ways at once. The board is under the camera and the plate is not, so the lamp
 * shrank with zoom while the opaque plate kept its fixed height; and the plate
 * is painted second. At office zoom (0.7) the 8px lamp came down to 5.6 screen
 * px above the anchor while the plate's top reached 4.3 px above it - so the
 * plate covered all but a sliver of the lens, and the alarm this whole pass
 * exists to show thinned out exactly as the view got wide enough to need it.
 *
 * So the lamp is CHROME, like the lettering it sits on: screen-space, fixed
 * size, drawn after the fill it must not disappear under. Anchored to the
 * plate's own box rather than to the board, because the plate is the thing it
 * has to stay clear of - the two cannot drift apart if only one of them
 * decides where both are.
 */
function sirenPlacement(box: {
  readonly left: number;
  readonly top: number;
  readonly width: number;
}): OfficePoint {
  const lamp = officeSpriteSize({ name: SIREN_FRAME_SPRITES[0] });
  return {
    x: box.left + box.width - lamp.width,
    y: box.top - lamp.height - SIREN_PLATE_GAP_PX,
  };
}

/**
 * The lettering the PLAN placed: cabin signs, pod plates, area names, boards.
 *
 * Two passes, because a sign is two things in two coordinate spaces: the board
 * it hangs on is world art under the camera, and the text on it is screen-space
 * so it stays crisp at every zoom. Both hang off the anchor the resolver
 * projected, so neither has any tile arithmetic of its own.
 *
 * THE BOARD GOES DOWN WHETHER OR NOT ITS PLATE DOES. This pass runs before the
 * lettering, under a transform the lettering has dropped, so it cannot know
 * that the frame will later find no room for the words - and it should not
 * wait to find out. A board with nothing on it is a blank plaque on a wall,
 * which is the same thing `officeSignLetteredAt` already leaves behind at
 * office zoom, and a wall with a board-shaped hole in it would be worse.
 */
export function drawSignArt(args: {
  readonly ctx: CanvasRenderingContext2D;
  readonly signs: ReadonlyArray<OfficeSignToDraw>;
  readonly theme: OfficeTheme;
}): void {
  const { ctx, signs, theme } = args;
  for (const entry of signs) {
    // A FLOATING SIGN HAS NO BOARD: there is no wall under it to hang one on,
    // and the tile it would hang in is furniture. See `OfficeSignMount`.
    if (entry.mount.kind === "floating") continue;
    const name = signSpriteFor(entry.sign);
    if (name === null) continue;
    const boardX = signBoardX(entry, name);
    drawOfficeSprite(
      ctx,
      { name },
      { x: boardX, y: entry.anchor.y + signArtOverhang(name) },
      theme,
    );
  }
}

/**
 * WHICH SIGN KEEPS ITS PLATE when two of them want the same pixels.
 *
 * Signage is laid out in this order and a plate that finds no room is dropped,
 * so the order is a statement about what a reader can least afford to lose: a
 * host's building before a civic room before an area before a cabin, and the
 * boards and pod plates - the smallest, most numerous lettering, and the only
 * kind whose subject is also named by a name tag underneath it - after them.
 * The head's board is last because the wall above it is free
 * ({@link WALL_COUNT_LIFT}).
 */
const SIGN_PLATE_RANK: Readonly<Record<OfficeSignKind, number>> = {
  host: 0,
  civic: 1,
  area: 2,
  room: 3,
  board: 4,
  pod: 5,
  plate: 6,
  "hq-board": 7,
};

function signLiftOf({ mount, sign }: OfficeSignToDraw): OfficeLabelShift {
  if (mount.kind === "floating") return FLOATING_SIGN_LIFT;
  return sign.kind === "hq-board" || sign.kind === "plate"
    ? WALL_COUNT_LIFT
    : OFFICE_LABEL_FIXED;
}

/** Signs in the order their plates claim space, cheapest stable tiebreak last. */
const signOrderScratch: OfficeSignToDraw[] = [];

export function drawSignLabels(args: {
  readonly ctx: CanvasRenderingContext2D;
  readonly signs: ReadonlyArray<OfficeSignToDraw>;
  readonly camera: OfficeCamera;
  readonly palette: OfficePalette;
  readonly lod: OfficeLod;
  /** For the one sign that carries art in this pass: the ward's beacon. */
  readonly theme: OfficeTheme;
  /** Everything already lettered this frame; see {@link OfficeLabelSpace}. */
  readonly space: OfficeLabelSpace;
}): void {
  const { camera, ctx, lod, palette, signs, space, theme } = args;
  const ordered = resetScratch(signOrderScratch);
  for (const entry of signs) ordered.push(entry);
  ordered.sort(
    (a, b) =>
      SIGN_PLATE_RANK[a.sign.kind] - SIGN_PLATE_RANK[b.sign.kind] ||
      a.anchor.y - b.anchor.y ||
      a.anchor.x - b.anchor.x,
  );
  for (const entry of ordered) {
    const name = signSpriteFor(entry.sign);
    const baseline =
      entry.anchor.y +
      (name === null ? 0 : signArtOverhang(name)) +
      SIGN_LABEL_BASELINE;
    const screenX =
      officeSignCenterX(entry) * camera.zoom + camera.x - entry.shiftLeftPx;
    const plateText = signPlateText(entry).toUpperCase();
    // A FLOATING SIGN HANGS ABOVE ITS ROOM rather than inside its first row.
    //
    // TWO SPACES, deliberately. The room's own head-room is world art and
    // scales with the camera ({@link FIGURE_OVERHANG}); the air above it is
    // the plate's, and a plate's backing is a fixed fourteen pixels tall
    // whatever the camera is doing - the same argument the archive's two-row
    // lift is made in. A clearance measured wholly in rows clears the
    // furniture at close-up and sits back down on it as the reader zooms out;
    // one measured wholly in screen pixels drifts off the room instead.
    //
    // MEASURED FROM THE MOUNT'S CLEARANCE, NOT THE ANCHOR. The resolver is
    // where the room's own bounds are known; a lift taken from the sign's tile
    // is a row short at every help desk. See {@link OfficeSignMount}.
    const anchorY =
      entry.mount.kind === "floating"
        ? (entry.mount.clearWorldY - FIGURE_OVERHANG) * camera.zoom +
          camera.y -
          FLOATING_SIGN_GAP_PX -
          OFFICE_SIGN_PADDING_Y
        : baseline * camera.zoom + camera.y;
    // WHERE THE PLATE ACTUALLY LANDS, once the rest of the frame's lettering
    // is accounted for. A FLOATING plate may lift a line out of the way - it
    // hangs in air over its room by construction, which is exactly what
    // `OfficeSignMount` distinguishes - and a WALL plate may not, because the
    // board sprite it sits on went down in the world pass and cannot follow.
    // Plates and the head's board go up a line all the same
    // ({@link WALL_COUNT_LIFT}).
    // Either way a plate with nowhere to go is dropped rather than painted
    // over the one already there.
    ctx.save();
    applySignPlateFont(ctx);
    const lettering: SignPlateLettering = {
      text: plateText,
      screenX,
      screenY: anchorY,
      maxWidthPx: entry.maxWidthPx,
    };
    const offered = signPlateBox(ctx, lettering);
    ctx.restore();
    const box = placeOfficeLabel(
      space,
      {
        left: offered.left,
        right: offered.left + offered.width,
        top: offered.top,
        bottom: offered.top + offered.height,
      },
      signLiftOf(entry),
    );
    if (box === null) continue;
    const screenY = anchorY + (box.top - offered.top);
    drawSignPlate(ctx, { ...lettering, screenY }, palette);
    // THE WARD'S BEACON, where a ward has one: Mission control's medbay, which
    // has no street for an ambulance to come down. Which frame is up is
    // the resolver's answer - it is the one place the room's occupancy and the
    // clock meet - and a sign that carries no beacon says `null`.
    //
    // AFTER the plate, and measured from the box the space GAVE it rather than
    // the one the camera asked for, so a lifted plate takes its lamp with it.
    if (entry.sirenFrame !== null) {
      drawOfficeSprite(
        ctx,
        { name: SIREN_FRAME_SPRITES[entry.sirenFrame] },
        sirenPlacement({
          left: box.left,
          top: box.top,
          width: box.right - box.left,
        }),
        theme,
      );
    }
    // THE CLAIM ONLY AT CLOSE-UP. The name is what a plate is for; the role
    // under it is a second plate's worth of pixels, and at office zoom it
    // would double the signage on a floor that is already mostly signage.
    if (lod < 2 || entry.subtext === null) continue;
    const subtext = truncateSign(
      entry.subtext,
      signMaxChars(entry.sign.widthTiles),
    ).toUpperCase();
    // A LINE UNDER THE PLATE ABOVE, and BOTH halves of that are screen-space.
    //
    // Measured from where the first plate actually landed rather than from
    // `baseline`: the two agree for a wall sign and only the first is true
    // for a floating one, which would otherwise sit its claim back down in
    // the room the name was lifted out of.
    //
    // And the line height is NOT multiplied by the camera. `drawSignLabels`
    // runs under `setTransform(dpr, 0, 0, dpr, 0, 0)` - the zoom is out of
    // the transform by then, because a plate magnified by the camera is a
    // blur at 4x - so `signPlateBox` returns a plate a fixed fourteen pixels
    // tall at every zoom. Stacking a fixed-height plate under another one
    // takes a fixed offset: scaled, it left a 28px hole at close-up and
    // overlapped the name it belongs to below 1x.
    const subY = screenY + OFFICE_SIGN_FONT_PX + OFFICE_SIGN_PADDING_Y * 2;
    ctx.save();
    applySignPlateFont(ctx);
    const subLettering: SignPlateLettering = {
      text: subtext,
      screenX,
      screenY: subY,
      maxWidthPx: null,
    };
    const subOffered = signPlateBox(ctx, subLettering);
    ctx.restore();
    // FIXED, and dropped rather than moved. The claim reads as a second line of
    // the plate above it, so a line of air between them would read as a label
    // for whatever it had drifted onto instead.
    const subBox = placeOfficeLabel(
      space,
      {
        left: subOffered.left,
        right: subOffered.left + subOffered.width,
        top: subOffered.top,
        bottom: subOffered.top + subOffered.height,
      },
      OFFICE_LABEL_FIXED,
    );
    if (subBox === null) continue;
    drawSignPlate(ctx, subLettering, palette);
  }
}

/**
 * A board is already laid out to its own width by the resolver, so truncating
 * it here would cut a reading that was chosen to fit. A NAME is different: it
 * cannot be abbreviated by rule and keeps the ellipsis it always had.
 *
 * A CIVIC SIGN IS A SUMMARY, not a name, and so belongs with the boards: its
 * widest reading is the room plus what is in it (`Infirmary · 3 of 4`), chosen
 * by `officeCivicSignText` against the same measured face this draws in. Cut
 * to twelve characters here it would come out `INFIRMARY ·…` - the
 * `BULLPEN · 9…` the ladder exists to prevent, one sign kind later.
 */
function signPlateText(entry: OfficeSignToDraw): string {
  if (
    entry.sign.kind === "board" ||
    entry.sign.kind === "hq-board" ||
    entry.sign.kind === "civic"
  ) {
    return entry.text;
  }
  return truncateSign(entry.text, signMaxChars(entry.sign.widthTiles));
}

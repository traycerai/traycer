import {
  SIDE_STRIP_DEFAULT_WIDTH_PX,
  SIDE_STRIP_MAX_WIDTH_PX,
  PHONE_STRIP_MIN_WIDTH_PX,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";

/**
 * The one width rule of the phone shell: what level 1 (the tasks and Tracy)
 * draws, what level 2 (what lives inside the current level-1 item) draws, and
 * how many content tiles fit.
 *
 * Pure, and keyed on the width alone: nothing here knows what device it runs
 * on, so a window the OS hands the app in Split View gets the form its width
 * earns. `useMobileLayoutForm` is the measured read; every surface asks that
 * rather than deciding from a width of its own.
 */

/** Chosen: the narrowest a content tile gets before it stops being readable. */
const MOBILE_PANE_MIN_WIDTH_PX = 384;

/** Measured: the bots sidebar's width where the bot tab had room for it. */
const MOBILE_COLUMN_WIDTH_PX = 256;

/**
 * Chosen: the tight end of the level-2 column, the narrowest that still shows
 * a row's name. Between this and {@link MOBILE_COLUMN_WIDTH_PX} the column
 * takes its minimum so the pane keeps its own.
 */
const MOBILE_COLUMN_MIN_WIDTH_PX = 220;

/** Chosen: narrower than this, the shell draws phone portrait's form. */
const MOBILE_SIDEBAR_FORMS_MIN_WIDTH_PX = 444;

/**
 * The desktop strip expanded, at its default width. Whether the sidebar fits is
 * decided at this width whatever width the person gave it, so a resize never
 * moves the sidebar off screen or brings it back.
 */
const MOBILE_SIDEBAR_WIDTH_PX = SIDE_STRIP_DEFAULT_WIDTH_PX;

/**
 * Measured: the widest phone viewport in portrait is 466, and the next panel
 * up in portrait is 669, so this sits just above the first. It is a limit on
 * the VIEWPORT, not on the content box: a phone's status column can take 84 of
 * that 466.
 */
export const MOBILE_PHONE_PORTRAIT_WIDTH_LIMIT_PX = 467;

/**
 * `"expanded"` is the sidebar beside the content, `"hidden"` the same sidebar
 * off screen and taking no width. A touch screen has no strip of icons between
 * the two.
 */
export type MobileLevel1Form = "drawer" | "expanded" | "hidden";

export type MobileLevel2Form =
  | "bar"
  | "menu"
  | {
      readonly column:
        | typeof MOBILE_COLUMN_MIN_WIDTH_PX
        | typeof MOBILE_COLUMN_WIDTH_PX;
    };

export type MobileTileCount = 1 | 2;

export interface MobileLayoutFormInput {
  /** The shell's box after the safe-area insets. */
  readonly contentWidth: number;
  readonly phonePortrait: boolean;
  /** The screen held upright, whatever its width. */
  readonly portrait: boolean;
  /** Whether the person has the sidebar open, which draws only where it fits. */
  readonly sidebarOpen: boolean;
  /** How many tiles the person has open; `tiles` answers how many of them show. */
  readonly openTiles: MobileTileCount;
  /** The width the person gave the sidebar. */
  readonly sidebarWidth: number;
}

export interface MobileLayoutForm {
  readonly level1: MobileLevel1Form;
  readonly level2: MobileLevel2Form;
  readonly tiles: MobileTileCount;
  /**
   * The width the sidebar draws at where it shows: beside the content, the
   * person's width as far as every shown tile keeps its minimum.
   */
  readonly sidebarWidth: number;
}

/**
 * Whether the screen has room for the sidebar, a column and a pane at once, as a
 * tablet on its side does. There the sidebar starts open and the person's
 * choice is kept; on every other screen it starts hidden.
 */
export function mobileSidebarStartsOpen(input: {
  readonly contentWidth: number;
  readonly portrait: boolean;
}): boolean {
  return (
    !input.portrait &&
    input.contentWidth >=
      MOBILE_SIDEBAR_WIDTH_PX +
        MOBILE_COLUMN_WIDTH_PX +
        MOBILE_PANE_MIN_WIDTH_PX
  );
}

/**
 * Whether the sidebar fits beside every tile the person has open. The second
 * tile is the later ask, so the sidebar makes way for it; upright, where one
 * tile shows whatever is open, it has only that one to fit beside.
 */
export function mobileSidebarFits(input: {
  readonly contentWidth: number;
  readonly portrait: boolean;
  readonly openTiles: MobileTileCount;
}): boolean {
  const tiles = input.portrait ? 1 : input.openTiles;
  return (
    input.contentWidth >=
    MOBILE_SIDEBAR_WIDTH_PX + tiles * MOBILE_PANE_MIN_WIDTH_PX
  );
}

/**
 * The widest the sidebar draws beside `tiles` tiles: what leaves each its
 * minimum, never under the width the sidebar was let in at.
 */
export function mobileSidebarMaxWidth(
  contentWidth: number,
  tiles: MobileTileCount,
): number {
  return Math.min(
    SIDE_STRIP_MAX_WIDTH_PX,
    Math.max(
      MOBILE_SIDEBAR_WIDTH_PX,
      contentWidth - tiles * MOBILE_PANE_MIN_WIDTH_PX,
    ),
  );
}

function sidebarWidthWithin(width: number, maxWidth: number): number {
  return Math.min(maxWidth, Math.max(PHONE_STRIP_MIN_WIDTH_PX, width));
}

/** Level 2 beside one tile: the widest column that leaves the pane its minimum. */
export function mobileLevel2BesideOneTile(
  contentWidth: number,
  level1Width: number,
): MobileLevel2Form {
  const besidePane = level1Width + MOBILE_PANE_MIN_WIDTH_PX;
  if (contentWidth >= besidePane + MOBILE_COLUMN_WIDTH_PX) {
    return { column: MOBILE_COLUMN_WIDTH_PX };
  }
  if (contentWidth >= besidePane + MOBILE_COLUMN_MIN_WIDTH_PX) {
    return { column: MOBILE_COLUMN_MIN_WIDTH_PX };
  }
  return "menu";
}

/**
 * A second tile needs two panes, beside the sidebar where that is open, and
 * the column makes way for it at every width: while two tiles show, level 2 is
 * the menu. A narrow enough window draws phone portrait's form whatever the
 * orientation.
 *
 * Upright, one tile shows whatever the width: the second keeps its slot for
 * the turn back onto the side, and the person reads the first alone meanwhile.
 * The one place orientation, not width, decides; a tablet on its side in Split
 * View still gets what its width earns.
 */
export function resolveMobileLayoutForm(
  input: MobileLayoutFormInput,
): MobileLayoutForm {
  const { contentWidth, phonePortrait, portrait, openTiles } = input;
  const overWidth = sidebarWidthWithin(
    input.sidebarWidth,
    SIDE_STRIP_MAX_WIDTH_PX,
  );
  if (phonePortrait || contentWidth < MOBILE_SIDEBAR_FORMS_MIN_WIDTH_PX) {
    return {
      level1: "drawer",
      level2: "bar",
      tiles: 1,
      sidebarWidth: overWidth,
    };
  }
  const docked = input.sidebarOpen && mobileSidebarFits(input);
  const tiles: MobileTileCount =
    openTiles === 2 &&
    !portrait &&
    contentWidth >=
      (docked ? MOBILE_SIDEBAR_WIDTH_PX : 0) + 2 * MOBILE_PANE_MIN_WIDTH_PX
      ? 2
      : 1;
  if (!docked) {
    return {
      level1: "hidden",
      level2: tiles === 2 ? "menu" : mobileLevel2BesideOneTile(contentWidth, 0),
      tiles,
      sidebarWidth: overWidth,
    };
  }
  const sidebarWidth = sidebarWidthWithin(
    input.sidebarWidth,
    mobileSidebarMaxWidth(contentWidth, tiles),
  );
  return {
    level1: "expanded",
    level2:
      tiles === 2
        ? "menu"
        : mobileLevel2BesideOneTile(contentWidth, sidebarWidth),
    tiles,
    sidebarWidth,
  };
}

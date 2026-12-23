import {
  SIDE_STRIP_DEFAULT_WIDTH_PX,
  SIDE_STRIP_RAIL_WIDTH_PX,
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

/** The desktop strip's rail, which is what draws here. */
const MOBILE_RAIL_WIDTH_PX = SIDE_STRIP_RAIL_WIDTH_PX;

/** The desktop strip expanded, at its default width. */
const MOBILE_EXPANDED_STRIP_WIDTH_PX = SIDE_STRIP_DEFAULT_WIDTH_PX;

/**
 * Measured: the widest phone viewport in portrait is 466, and the next panel
 * up in portrait is 669, so this sits just above the first. It is a limit on
 * the VIEWPORT, not on the content box: a phone's status column can take 84 of
 * that 466.
 */
export const MOBILE_PHONE_PORTRAIT_WIDTH_LIMIT_PX = 467;

/** The person's own choice between the two strips, where both fit. */
export type MobileStripPreference = "expanded" | "rail";

/**
 * What the open Duo on its side does with level 1, or `"none"` on every other
 * screen: `"hidden"` off screen until it is asked for, `"docked"` beside the
 * content.
 */
export type MobileSidebar = "none" | "hidden" | "docked";

/** `"hidden"` is the expanded strip, off screen and taking no width. */
export type MobileLevel1Form = "drawer" | "rail" | "expanded" | "hidden";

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
  readonly stripPreference: MobileStripPreference;
  readonly sidebar: MobileSidebar;
  /** How many tiles the person has open; `tiles` answers how many of them show. */
  readonly openTiles: MobileTileCount;
}

export interface MobileLayoutForm {
  readonly level1: MobileLevel1Form;
  readonly level2: MobileLevel2Form;
  readonly tiles: MobileTileCount;
}

/** The expanded strip takes the row only where it leaves a column and a pane beside it. */
export function mobileExpandedStripFits(contentWidth: number): boolean {
  return (
    contentWidth >=
    MOBILE_EXPANDED_STRIP_WIDTH_PX +
      MOBILE_COLUMN_WIDTH_PX +
      MOBILE_PANE_MIN_WIDTH_PX
  );
}

const LEVEL1_WIDTH_PX: Record<MobileLevel1BesideContent, number> = {
  rail: MOBILE_RAIL_WIDTH_PX,
  expanded: MOBILE_EXPANDED_STRIP_WIDTH_PX,
  hidden: 0,
};

type MobileLevel1BesideContent = Exclude<MobileLevel1Form, "drawer">;

/**
 * Two tiles and the docked sidebar do not fit the Duo together, and the second
 * tile is the later ask, so the sidebar hides while two are open.
 */
function level1BesideContent(
  input: MobileLayoutFormInput,
): MobileLevel1BesideContent {
  if (input.sidebar !== "none") {
    return input.sidebar === "docked" && input.openTiles === 1
      ? "expanded"
      : "hidden";
  }
  return input.stripPreference === "expanded" &&
    mobileExpandedStripFits(input.contentWidth)
    ? "expanded"
    : "rail";
}

/** Level 2 beside one tile: the widest column that leaves the pane its minimum. */
function level2BesideOneTile(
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
 * A second tile needs two panes beside whichever strip draws, and
 * the column makes way for it at every width: while two tiles show, level 2 is
 * the menu. Below the rail and one pane nothing fits beside the content, which
 * is phone portrait's form whatever the orientation.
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
  if (
    phonePortrait ||
    contentWidth < MOBILE_RAIL_WIDTH_PX + MOBILE_PANE_MIN_WIDTH_PX
  ) {
    return { level1: "drawer", level2: "bar", tiles: 1 };
  }
  const level1 = level1BesideContent(input);
  const level1Width = LEVEL1_WIDTH_PX[level1];
  if (
    openTiles === 2 &&
    !portrait &&
    contentWidth >= level1Width + 2 * MOBILE_PANE_MIN_WIDTH_PX
  ) {
    return { level1, level2: "menu", tiles: 2 };
  }
  return {
    level1,
    level2: level2BesideOneTile(contentWidth, level1Width),
    tiles: 1,
  };
}

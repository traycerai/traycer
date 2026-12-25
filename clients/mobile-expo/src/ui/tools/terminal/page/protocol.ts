import type { ITheme } from "@xterm/xterm";
import type {
  TerminalKeyBarActionKey,
  TerminalKeyBarModifiers,
} from "@/lib/terminals/terminal-key-sequences";

export interface Grid {
  cols: number;
  rows: number;
}

export interface Look {
  theme: ITheme;
  fontFamily: string;
  fontSize: number;
  cursorStyle: "block" | "bar" | "underline";
  cursorBlink: boolean;
}

/** Output for the page to parse. Bytes travel as base64. */
export interface Output {
  id: number;
  /** Set on a full redraw, with the grid the host drew it for. */
  redraw: Grid | null;
  encoding: "text" | "base64";
  data: string;
}

/** App to page. */
export type Command =
  | { type: "write"; output: readonly Output[] }
  /** The grid every viewer shares, as the host decided it. */
  | { type: "grid"; grid: Grid }
  | { type: "look"; look: Look }
  | {
      type: "key";
      key: TerminalKeyBarActionKey;
      modifiers: TerminalKeyBarModifiers;
    }
  | { type: "paste"; text: string }
  | { type: "focus" | "blur" }
  | { type: "selectWord" | "selectAll" | "clearSelection" }
  | { type: "readSelection"; purpose: "copy" | "quote" }
  | { type: "find"; query: string; forward: boolean; incremental: boolean }
  | { type: "endFind" }
  | { type: "scrollToEnd" }
  /** The host answers color queries itself, so the page's answers are dropped. */
  | { type: "hostAnswersColors"; value: boolean };

/** Page to app. */
export type PageEvent =
  /** The page can take commands. */
  | { type: "ready" }
  /** The grid that fits the page's box. */
  | { type: "fits"; grid: Grid }
  | { type: "parsed"; ids: readonly number[] }
  | { type: "input"; data: string }
  | { type: "link"; url: string }
  /** A program in the terminal wrote to the clipboard (OSC 52). */
  | { type: "clipboard"; text: string }
  | { type: "focus"; focused: boolean }
  | {
      type: "menu";
      x: number;
      y: number;
      word: boolean;
      selected: boolean;
    }
  | { type: "selection"; purpose: "copy" | "quote"; text: string }
  | { type: "dismissMenu" }
  | { type: "scrolled"; atEnd: boolean }
  | { type: "found"; index: number; total: number }
  | { type: "failed"; message: string };

export interface PageOptions {
  look: Look;
}

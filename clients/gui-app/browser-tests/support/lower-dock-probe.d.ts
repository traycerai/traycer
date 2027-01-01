/**
 * The dock-row fixture page's probe (`window.__lowerDock`), declared once for
 * every spec that drives that page.
 */
export type WorkingState = "none" | "plain" | "agents" | "waiting";
export type ChipsState = "none" | "one" | "many";
export type ViewState = "bots" | "detailed";
export type ChatMode = "bot" | "agent";

export type CardState =
  | "low-usage"
  | "switching"
  | "waiting"
  | "switch-back"
  | "approval"
  | "file-approval";

export interface DockState {
  readonly working: WorkingState;
  readonly agents: number;
  readonly background: number;
  readonly failed: number;
  readonly list: "none" | "working" | "failed";
  readonly doing: string;
  readonly chips: ChipsState;
  readonly view: ViewState;
  readonly chat: ChatMode;
  readonly question: boolean;
  /** Open question requests the chat holds. */
  readonly requests: number;
  /** Open permission requests a child agent of the chat holds. */
  readonly childRequests: number;
  /** The cards that stand above the line. */
  readonly cards: ReadonlyArray<CardState>;
  /** The tile's width cap in pixels, or `null` for none. */
  readonly pane: number | null;
  readonly queue: boolean;
  readonly reconnecting: boolean;
  readonly tintTranscript: boolean;
}

export interface RecordedStop {
  readonly epicId: string;
  readonly agentId: string;
  readonly cascade: boolean;
}

export interface LowerDockProbe {
  readonly ready: boolean;
  readonly set: (patch: Partial<DockState>) => void;
  readonly state: () => DockState;
  readonly scrollTo: (end: "top" | "bottom") => void;
  readonly dismissKeyboard: () => void;
  readonly enterKeyboard: () => void;
  readonly setNativeKeyboard: (open: boolean, insetPx: number) => void;
  readonly stops: () => ReadonlyArray<RecordedStop>;
  readonly clearStops: () => void;
  readonly holdStops: () => void;
  readonly releaseStops: () => void;
  readonly openedChats: () => ReadonlyArray<string>;
}

declare global {
  interface Window {
    __lowerDock?: LowerDockProbe;
  }
}

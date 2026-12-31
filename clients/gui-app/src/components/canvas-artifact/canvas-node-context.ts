import type { CanvasPageError } from "@/lib/sandbox/canvas-bridge";
import { createContext, useContext } from "react";
import type {
  CanvasBoard,
  CanvasNote,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import type { Node } from "@xyflow/react";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type { CanvasFrameEvents } from "./canvas-frame";
import type { CanvasLayoutStorePort } from "./canvas-layout-store";
export interface CanvasNodeData extends Record<string, unknown> {
  readonly path: string;
  readonly board: CanvasBoard | null;
  readonly note: CanvasNote | null;
  readonly live: boolean;
  readonly readMode?: "visible" | "preload" | "paused";
  readonly play: boolean;
}
export type CanvasFlowNode = Node<CanvasNodeData>;
export interface CanvasNodeActions {
  readonly viewOnly: boolean;
  readonly selectionEnabled: boolean;
  /** The armed comment tool wins over play: a playing board gets the edit
   * shield so clicks pick elements instead of reaching the page. */
  readonly commentMode: boolean;
  /** Hand tool or Space held: boards pass drags to the canvas so it pans. */
  readonly panMode: boolean;
  readonly onAddError: (path: string, error: CanvasPageError) => void;
  readonly sourceForBoard: (path: string) => SandboxSource | null;
  readonly frameEvents: CanvasFrameEvents | null;
  readonly renameBoard: (path: string, title: string) => void;
  readonly startPlay: (path: string) => void;
  readonly stopPlay: () => void;
  /** The one board playing in place; play is per board, never canvas-wide. */
  readonly playingBoard: string | null;
  readonly fullscreenPath: string | null;
  readonly navigation: Readonly<
    Record<
      string,
      | {
          readonly search: string;
          readonly hash: string;
          readonly visit: number;
        }
      | undefined
    >
  >;
  readonly resize: (
    id: string,
    frame: { x: number; y: number; width: number; height: number },
  ) => void;
  readonly setNoteText: (id: string, text: string) => void;
  readonly removeNote: (id: string) => void;
  /** Patches note fields (text, size, colour) through one layout transaction. */
  readonly updateNote: (id: string, patch: CanvasNote) => void;
  /** Auto-grows note height around text without surfacing over-cap refusals. */
  readonly growNoteHeight: (id: string, height: number) => void;
  /** The note whose text is being edited in place; a placed note starts here. */
  readonly editingNote: string | null;
  readonly setEditingNote: (id: string | null) => void;
  /** Writes a measured height for a board whose layout entry has none yet. */
  readonly fitBoardHeight: (path: string, height: number) => void;
  readonly fullscreen: (path: string) => void;
  /** Where a retyped text of a board becomes a step to undo. */
  readonly textHistory: Pick<
    CanvasLayoutStorePort,
    "recordText" | "settleText"
  >;
}
export const CanvasNodeContext = createContext<CanvasNodeActions | null>(null);
export function useCanvasNodeActions(): CanvasNodeActions {
  const actions = useContext(CanvasNodeContext);
  if (actions === null)
    throw new Error("Canvas nodes require a canvas surface");
  return actions;
}

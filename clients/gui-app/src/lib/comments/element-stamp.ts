import type { CommentAnchorInsert } from "@traycer/protocol/host/epic/unary-schemas";
import type { CanvasSelection } from "@/components/canvas-artifact/canvas-selection-store";

/** The change that writes a stamped id into its board's file. */
export interface StampInsertion {
  readonly insert: CommentAnchorInsert;
  /** The hash the file has once the id is in it. */
  readonly sha256After: string;
}

/**
 * Why there is no such change. `not-insertable` when the file cannot take an id
 * on that element, whatever is picked again.
 */
export type StampFailure =
  | "page-changed"
  | "page-unreadable"
  | "not-insertable";

/** An element of a live page that has an id its file does not have yet. */
export interface ElementStamp {
  /**
   * Works out the change to the file. The live page counts as the changed file
   * from then on, so it stays when that file arrives.
   */
  readonly insertion: () => Promise<StampInsertion | StampFailure>;
  /**
   * The file does not have the id. A page that counted as having it goes, and
   * any other gives it up.
   */
  readonly disown: () => void;
}

/** Writes comment ids into the live pages of one surface. */
export interface ElementStamper {
  /**
   * `page-changed` when the page is no longer the one the element was picked
   * in. `refused` when it is, and the element cannot take an id there: its
   * script made copies of it, or its file has no place for one. An element that
   * has the same id already is stamped too.
   */
  readonly stamp: (
    selection: CanvasSelection,
    elementId: string,
  ) => Promise<ElementStamp | "page-changed" | "refused">;
  /** Whether the board's file has the id, rather than only its live page. */
  readonly isInFile: (boardPath: string, elementId: string) => Promise<boolean>;
}

import type { RestoreResultEntry } from "@traycer/protocol/persistence/epic/checkpoint-manifests";

/**
 * The driver of the chat with no stated kind (`window.__unlabelledClosed`),
 * declared once for every spec that drives that page.
 */
export interface UnlabelledClosedDriver {
  readonly ready: boolean;
  readonly answer: (result: { readonly kindlessAreUpdating?: boolean }) => void;
  readonly clearAnswer: () => void;
  readonly stateKind: (kind: "bot" | "thread") => void;
  readonly madeHere: () => void;
  readonly runsOlder: () => void;
  readonly runsCurrent: () => void;
  readonly sent: () => ReadonlyArray<string>;
  readonly editWithRevert: (results: ReadonlyArray<RestoreResultEntry>) => void;
  readonly restoreCompleted: (
    results: ReadonlyArray<RestoreResultEntry>,
  ) => void;
}

declare global {
  interface Window {
    __unlabelledClosed?: UnlabelledClosedDriver;
  }
}

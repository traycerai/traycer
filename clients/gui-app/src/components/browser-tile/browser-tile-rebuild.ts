import { createContext, useCallback, useState } from "react";

/**
 * What a tile's viewer had when a lost connection took its surface down.
 * `"held"`: the tab at Fit; a claim would undo a fixed size, so a hold at one
 * leaves nothing. `"owed"`: a Fit it had asked for, or still had to ask for,
 * that no holder had answered.
 */
export type BrowserTileHold = "held" | "owed" | null;

export interface BrowserTileRebuild {
  /**
   * The surface being built replaces one that a lost connection took down.
   * Nobody opened it, so it asks for the tab only for the hold it had.
   */
  readonly afterLoss: boolean;
  readonly readHold: () => BrowserTileHold;
  readonly noteHold: (hold: BrowserTileHold) => void;
  /** The rebuild is over: its native surface reported, or a person pressed. */
  readonly end: () => void;
}

/** The default serves a surface outside a browser tab's tile: always opened. */
export const BrowserTileRebuildContext = createContext<BrowserTileRebuild>({
  afterLoss: false,
  readHold: () => null,
  noteHold: () => {},
  end: () => {},
});

type TilePhase = "new" | "shown" | "lost";

/**
 * Remembers a tile's hold for the surface built after a lost connection.
 * `activation` names the tab and how the tile is shown: a change of it is a
 * person's opening, during a loss too.
 */
export function useBrowserTileRebuild(tile: {
  readonly activation: string;
  readonly shown: boolean;
  readonly loss: boolean;
}): BrowserTileRebuild {
  const { activation, shown, loss } = tile;
  const [record, setRecord] = useState<{
    readonly activation: string;
    readonly phase: TilePhase;
  }>({ activation, phase: "new" });
  const before = record.activation === activation ? record.phase : "new";
  let phase = before;
  if (loss && before === "shown") phase = "lost";
  else if (shown && before === "new") phase = "shown";
  if (record.activation !== activation || record.phase !== phase)
    setRecord({ activation, phase });
  const [memory] = useState(createHoldMemory);
  const end = useCallback(() => {
    setRecord((current) =>
      current.phase === "lost" ? { ...current, phase: "new" } : current,
    );
  }, []);
  return { afterLoss: phase === "lost", ...memory, end };
}

function createHoldMemory(): Pick<BrowserTileRebuild, "readHold" | "noteHold"> {
  let hold: BrowserTileHold = null;
  return {
    readHold: () => hold,
    noteHold: (next) => {
      hold = next;
    },
  };
}

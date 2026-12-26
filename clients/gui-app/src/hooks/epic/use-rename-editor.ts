import { useCallback, useState } from "react";
import type { LaneWriteBaseline } from "@/stores/epics/open-epic/runtime/epic-write-command";

type RenameEditor =
  | { readonly state: "closed" }
  | { readonly state: "open"; readonly refusedDraft: string | null }
  | { readonly state: "sent"; readonly draft: string };

const CLOSED: RenameEditor = { state: "closed" };

/** An artifact's rename as its editor sends it. */
export interface SentArtifactRename {
  /** What the editor opened on: see {@link useOpenedArtifact}. */
  readonly openedOn: LaneWriteBaseline | null | undefined;
  /** Told how the rename ended: refused, or not. */
  readonly settled: (refused: boolean) => void;
}

export interface RenameEditorControl {
  readonly isOpen: boolean;
  /** Closed, with its rename still out. The row must stay to take it back. */
  readonly isSent: boolean;
  /** The refused rename the editor is open on, `null` for a new one. */
  readonly refusedDraft: string | null;
  readonly setOpen: (open: boolean) => void;
  /** Closes the editor. The caller reports how its write ended. */
  readonly send: (draft: string) => (refused: boolean) => void;
}

/**
 * Whether a rename editor is open. It closes as the rename is sent, and opens
 * again on that draft if the write is refused. An editor opened or ended since
 * then is left as it is.
 */
export function useRenameEditor(): RenameEditorControl {
  const [editor, setEditor] = useState<RenameEditor>(CLOSED);
  const setOpen = useCallback(
    (open: boolean) =>
      setEditor(open ? { state: "open", refusedDraft: null } : CLOSED),
    [],
  );
  const send = useCallback((draft: string) => {
    const sent: RenameEditor = { state: "sent", draft };
    setEditor(sent);
    return (refused: boolean): void =>
      setEditor((current) => {
        if (current !== sent) return current;
        return refused ? { state: "open", refusedDraft: draft } : CLOSED;
      });
  }, []);
  return {
    isOpen: editor.state === "open",
    isSent: editor.state === "sent",
    refusedDraft: editor.state === "open" ? editor.refusedDraft : null,
    setOpen,
    send,
  };
}

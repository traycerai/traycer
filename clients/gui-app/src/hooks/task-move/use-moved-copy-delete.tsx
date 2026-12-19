import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  MovedCopyDeleteDialog,
  type MovedCopyNote,
} from "@/components/task-move/moved-copy-delete-dialog";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useSelectionAuthorityAttached } from "@/hooks/host/use-selection-authority-attached";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { readSelectionFleetSnapshot } from "@/lib/host/owner-gone-write-routing";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isSurfacePinDeposed,
  type SurfacePinFleetView,
} from "@/stores/host/surface-host-selection-store";

const DELETE_COPY_METHOD = "epic.move.deleteCopy";

interface MovedCopy {
  readonly epicId: string;
  readonly chatId: string;
  /** The computer the agent moved away from: the only one asked to delete. */
  readonly sourceHostId: string;
  /** The old computer's name, or `null` while the directory has none. */
  readonly sourceLabel: string | null;
  /** Where the agent went, or `null` when this tab's agent did not move. */
  readonly moved: { readonly label: string } | null;
}

/**
 * "Delete old copy" on a tab left on the computer a moved agent left. The
 * call goes to that computer and no other: a chat with the same id runs on
 * the new one, so nothing may route it elsewhere. `open` is `null` while
 * that computer cannot take the call.
 */
export function useMovedCopyDelete(copy: MovedCopy): {
  readonly open: (() => void) | null;
  readonly dialog: ReactNode;
} {
  const [confirming, setConfirming] = useState(false);
  const source = copy.sourceLabel ?? "the old computer";
  const [note, setNote] = useState<MovedCopyNote | null>(null);
  const binding = useHostBinding();
  const leases = useHostLeases();
  const authorityAttached = useSelectionAuthorityAttached();
  const supported = useHostSupportsMethod(
    copy.sourceHostId,
    DELETE_COPY_METHOD,
  );
  const reachable = (fleet: SurfacePinFleetView) =>
    !isSurfacePinDeposed(copy.sourceHostId, fleet) &&
    resolveNamedHostClient(binding, copy.sourceHostId) !== null;
  const available =
    copy.moved !== null &&
    supported &&
    reachable({ authorityAttached, leases });
  // A computer that goes away closes the dialog; it never reopens by itself.
  if (confirming && !available) setConfirming(false);
  const closeSourceTiles = () =>
    useEpicCanvasStore
      .getState()
      .closeConfirmedDeletedAgentTiles(
        copy.epicId,
        copy.chatId,
        copy.sourceHostId,
      );
  const deletion = useHostMutation<
    HostRpcRegistry,
    typeof DELETE_COPY_METHOD,
    unknown,
    null
  >({
    client: () =>
      reachable(readSelectionFleetSnapshot())
        ? resolveNamedHostClient(binding, copy.sourceHostId)
        : null,
    method: DELETE_COPY_METHOD,
    mapVariables: () => ({ epicId: copy.epicId, chatId: copy.chatId }),
    options: {
      onSuccess: ({ outcome }) => {
        if (outcome === "kept") {
          setNote({
            text: `The copy on ${source} is still in use. Try again in a minute.`,
            failed: false,
          });
          return;
        }
        if (outcome === "absent") toast("The old copy was already removed.");
        setConfirming(false);
        closeSourceTiles();
      },
      onError: () =>
        setNote({ text: "Couldn’t delete the copy. Try again.", failed: true }),
    },
  });
  if (copy.moved === null || !available) return { open: null, dialog: null };
  return {
    open: () => {
      setNote(null);
      deletion.reset();
      setConfirming(true);
    },
    dialog: (
      <MovedCopyDeleteDialog
        open={confirming}
        onOpenChange={setConfirming}
        targetLabel={copy.moved.label}
        sourceLabel={source}
        pending={deletion.isPending}
        note={note}
        onConfirm={() => {
          if (!reachable(readSelectionFleetSnapshot())) {
            toast(`Couldn’t reach ${source}. Try again when it is on.`);
            setConfirming(false);
            return;
          }
          setNote(null);
          deletion.mutate(null);
        }}
      />
    ),
  };
}

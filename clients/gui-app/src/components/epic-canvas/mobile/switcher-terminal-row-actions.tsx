import { useSidebarCopyIdMenuEntry } from "@/components/epic-canvas/sidebar/use-sidebar-copy-id-menu-entry";
import { useState, type Ref } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarDropdownMenuItems } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { terminalRowMenuEntries } from "@/components/epic-canvas/sidebar/terminal-row-menu-entries";
import {
  useEpicTerminalRowActions,
  type EpicTerminalRowAuthority,
} from "@/components/epic-canvas/sidebar/use-epic-terminals-panel";
import { SwitcherRenameDialog } from "@/components/epic-canvas/mobile/switcher-rename-dialog";
import {
  SwitcherRowMenuGate,
  type SwitcherRowMenu,
} from "@/components/epic-canvas/mobile/switcher-row-menu-gate";
import type { SwitcherRowMenuHandle } from "@/components/epic-canvas/mobile/switcher-row-menu-press";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { isEditableRole } from "@/lib/epic-permissions";
import type { ListedTerminalSidebarSession } from "@/lib/terminals/reconcile-terminal-sidebar-sessions";

interface SwitcherTerminalRowActionsProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly hostId: string;
  readonly session: ListedTerminalSidebarSession;
  /** The row's own title. */
  readonly label: string;
  readonly durable: boolean;
  readonly authority: EpicTerminalRowAuthority;
  /**
   * Set where the row's own long press opens the menu (`SwitcherRowMenuPress`):
   * the row opens it through this, and no "…" is drawn. `null` draws the "…".
   */
  readonly pressHandle: Ref<SwitcherRowMenuHandle> | null;
}

/**
 * The per-row "…" actions for a raw terminal in the mobile switcher: the same
 * Rename, Copy ID, and Close the desktop row offers. Mutations use the same
 * lifetime authority (a durable row renames and closes through the host projection, a
 * compatibility row through the legacy manager RPCs, an unreachable or
 * capability-unknown one not at all). Only the rename affordance differs -
 * desktop edits the row in place, which has no touch analog, so this opens the
 * shared rename dialog and drives the identical mutation from it.
 *
 * Mutations require editor access; copying the session ID is always available.
 */
export function SwitcherTerminalRowActions(
  props: SwitcherTerminalRowActionsProps,
) {
  return (
    <SwitcherRowMenuGate
      nodeId={props.session.sessionId}
      name={props.label}
      pressHandle={props.pressHandle}
    >
      {(menu) => <SwitcherTerminalRowActionsBody {...props} {...menu} />}
    </SwitcherRowMenuGate>
  );
}

function SwitcherTerminalRowActionsBody(
  props: SwitcherTerminalRowActionsProps & SwitcherRowMenu,
) {
  const { authority, durable, epicId, hostId, session, tabId } = props;
  const canMutate = isEditableRole(useEpicPermissionRole());
  const [renameOpen, setRenameOpen] = useState(false);
  const actions = useEpicTerminalRowActions({
    epicId,
    tabId,
    hostId,
    session,
    durable,
    authority,
  });

  const copyIdEntry = useSidebarCopyIdMenuEntry(session.sessionId);

  const entries = terminalRowMenuEntries({
    copyIdEntry,
    closeDisabled: !canMutate || actions.closeDisabled,
    onStartRename: () => setRenameOpen(true),
    renameDisabled: !canMutate || !actions.canRename,
    onRequestClose: actions.requestClose,
    testIds: {
      rename: {
        dropdown: `switcher-terminal-rename-${session.sessionId}`,
        context: `switcher-terminal-context-rename-${session.sessionId}`,
      },
      close: {
        dropdown: `switcher-terminal-close-${session.sessionId}`,
        context: `switcher-terminal-context-close-${session.sessionId}`,
      },
    },
  });

  return (
    <>
      <DropdownMenu open={props.open} onOpenChange={props.onOpenChange}>
        <DropdownMenuTrigger asChild>{props.trigger}</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max">
          <SidebarDropdownMenuItems entries={entries} />
        </DropdownMenuContent>
      </DropdownMenu>
      <SwitcherRenameDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        title="Rename terminal"
        initialValue={actions.label}
        nodeId={session.sessionId}
        // Close on COMMIT, like the chat/artifact row above and the two epic
        // sidebar trees. Waiting on the mutation kept this dialog up for the
        // whole round trip, and up forever when the rename failed.
        //
        // A refusal is the one case that keeps it up: rename can go
        // unavailable while the dialog is open (the host stops being mutable,
        // or another row's rename is in flight - that pending flag is
        // panel-wide), and closing then would discard the typed title having
        // sent nothing. The return is synchronous, so the settle still happens
        // on the gesture rather than on the ack.
        onSubmit={(value) => {
          if (actions.submitRename(value)) setRenameOpen(false);
        }}
      />
    </>
  );
}

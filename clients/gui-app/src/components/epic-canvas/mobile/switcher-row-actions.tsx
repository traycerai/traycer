import {
  readWriteFieldBusy,
  useWriteFieldBusy,
} from "@/hooks/epic/use-write-field-busy";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import { useArtifactById } from "@/lib/epic-selectors";
import {
  useCallback,
  useState,
  type ReactElement,
  type RefObject,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { FileDown, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarDropdownMenuItems,
  type SidebarRowMenuEntry,
} from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import {
  useMenuAnchorHold,
  useOverlayAnchorHold,
} from "@/components/ui/overlay-anchor-hold";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { SwitcherRenameDialog } from "@/components/epic-canvas/mobile/switcher-rename-dialog";
import {
  useSwitcherRename,
  type SwitcherRowKind,
} from "@/components/epic-canvas/mobile/use-switcher-rename";
import { useEpicPermissionRole, useEpicNodeHostId } from "@/lib/epic-selectors";
import { useSidebarRowDropdownMount } from "@/components/epic-canvas/sidebar/use-sidebar-row-dropdown-mount";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  describeTreeDeleteDisclosure,
  selectionDescendantCounts,
  selectNestedAgentsKnown,
  type ArtifactDescendantCounts,
} from "@/lib/epic-tree-cascade";
import { useEpicStore } from "@/hooks/use-epic-store";
import { captureDeleteConfirmation } from "@/stores/epics/open-epic/runtime/epic-write-adoption-baseline";
import { useEpicDeleteChat } from "@/hooks/epic/use-epic-chat-mutations";
import { useChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import {
  CHAT_NOT_ADOPTED_COPY,
  type ChatWriteRoute,
} from "@/stores/epics/open-epic/chat-write-routing";
import {
  ArtifactRowExport,
  type ArtifactRowExportAction,
} from "@/components/epic-canvas/artifact-row-export";
import { useIndexArtifactExportAvailable } from "@/hooks/epic/use-index-artifact-export";
import {
  countsNestedMarkdown,
  hasNestedMarkdownArtifacts,
} from "@/lib/artifacts/artifact-export-selection";
import { LaneArtifactDeleteDialog } from "@/components/epic-canvas/sidebar/lane-artifact-delete-dialog";
import { useRemovedWhileOpen } from "@/components/epic-canvas/sidebar/use-removed-while-open";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  useArtifactPin,
  type ArtifactPinView,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import { useEpicDeleteArtifact } from "@/hooks/epic/use-epic-node-mutations";
import type { ArtifactExportFormat } from "@/lib/artifacts/artifact-export";
import { useTerminalKillFor } from "@/hooks/terminal/use-terminal-kill-for-mutation";
import { useDeletedArtifactsAvailable } from "@/hooks/epic/use-deleted-artifacts-available";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicIndexSubtreeDescendants } from "@/hooks/epic/use-epic-index-subtree-descendants";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import {
  findOpenArtifactInTab,
  findOpenTileInTab,
} from "@/stores/epics/canvas/canvas-selectors";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

interface SwitcherRowActionsProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly kind: SwitcherRowKind;
  /** Content id: the node id for chats/artifacts, the session id for a PTY. */
  readonly nodeId: string;
  readonly name: string;
}

const RENAME_TITLE: Record<SwitcherRowKind, string> = {
  chat: "Rename agent",
  artifact: "Rename artifact",
  terminal: "Rename terminal",
};

const EXPORT_LABELS: Record<ArtifactExportFormat, string> = {
  markdown: "Export as Markdown",
  pdf: "Export as PDF",
};

const EXPORT_NESTED_LABELS: Record<ArtifactExportFormat, string> = {
  markdown: "Export with nested artifacts as Markdown ZIP",
  pdf: "Export with nested artifacts as PDF ZIP",
};

interface RowMenuInput {
  readonly nodeId: string;
  readonly kind: SwitcherRowKind;
  readonly canMutate: boolean;
  /** A chat row's rename and delete gates, each on the host it is sent to. */
  readonly renameRoute: ChatWriteRoute;
  readonly deleteRoute: ChatWriteRoute;
  readonly renameBusy: boolean;
  /**
   * Whether the row takes a document export, and whether a nested one would
   * carry more than the row: `null` while that is not known yet, when the
   * entries are shown and not pressable, so none appears in an open menu.
   */
  readonly exportable: boolean | null;
  readonly exportNested: boolean | null;
  readonly exportPending: boolean;
  readonly closePending: boolean;
  readonly onExport: (
    format: ArtifactExportFormat,
    includeNested: boolean,
  ) => void;
  readonly onRename: () => void;
  readonly onDelete: () => void;
}

function rowMenuEntries(
  input: RowMenuInput,
  exportAvailable: boolean,
): ReadonlyArray<SidebarRowMenuEntry> {
  const { nodeId, kind, canMutate, renameRoute, deleteRoute } = input;
  const isTerminal = kind === "terminal";
  // Only the unadopted arm explains itself; a control whose computer cannot
  // take the write (on Traycer cloud, or a dead computer whoever serves) is
  // shown disabled with no copy of its own.
  const blockedTooltip = (route: ChatWriteRoute): string | null =>
    route === "unavailable" ? CHAT_NOT_ADOPTED_COPY : null;
  const exportEntry = (
    format: ArtifactExportFormat,
    includeNested: boolean,
    known: boolean,
  ): SidebarRowMenuEntry => ({
    kind: "item",
    id: includeNested ? `export-nested-${format}` : `export-${format}`,
    label: includeNested ? EXPORT_NESTED_LABELS[format] : EXPORT_LABELS[format],
    icon: <FileDown className="size-3.5" />,
    disabled: input.exportPending || !exportAvailable || !known,
    disabledTooltip: null,
    variant: "default",
    testIds: includeNested
      ? {
          dropdown: `switcher-export-nested-${format}-${nodeId}`,
          context: `switcher-export-nested-${format}-ctx-${nodeId}`,
        }
      : {
          dropdown: `switcher-export-${format}-${nodeId}`,
          context: `switcher-export-${format}-ctx-${nodeId}`,
        },
    onSelect: () => input.onExport(format, includeNested),
  });
  const nestedKnown = input.exportNested !== null;
  return [
    ...(input.exportable === false
      ? []
      : [
          exportEntry("markdown", false, input.exportable !== null),
          exportEntry("pdf", false, input.exportable !== null),
          ...(input.exportNested === false
            ? []
            : [
                exportEntry("markdown", true, nestedKnown),
                exportEntry("pdf", true, nestedKnown),
              ]),
          { kind: "separator" as const, id: "after-export" },
        ]),
    {
      kind: "item",
      id: "rename",
      label: "Rename",
      icon: <Pencil className="size-3.5" />,
      disabled:
        !canMutate || renameRoute !== "registry-rpc" || input.renameBusy,
      disabledTooltip: blockedTooltip(renameRoute),
      variant: "default",
      testIds: {
        dropdown: `switcher-rename-${nodeId}`,
        context: `switcher-rename-ctx-${nodeId}`,
      },
      onSelect: input.onRename,
    },
    { kind: "separator", id: "before-delete" },
    {
      kind: "item",
      id: "delete",
      label: isTerminal ? "Close" : "Delete",
      icon: <Trash2 className="size-3.5" />,
      disabled:
        !canMutate ||
        (isTerminal ? input.closePending : deleteRoute !== "registry-rpc"),
      disabledTooltip: isTerminal ? null : blockedTooltip(deleteRoute),
      variant: "destructive",
      testIds: {
        dropdown: `switcher-delete-${nodeId}`,
        context: `switcher-delete-ctx-${nodeId}`,
      },
      onSelect: input.onDelete,
    },
  ];
}

/**
 * Whether a nested export of a lane row carries more than the row: left out
 * for a row that takes no export, and `null` until both the row's kind and
 * the summary are known.
 */
function laneNestedOffer(
  exportable: boolean | null,
  descendants: ArtifactDescendantCounts | null,
): boolean | null {
  if (exportable === false) return false;
  if (exportable === null || descendants === null) return null;
  return countsNestedMarkdown(descendants);
}

/** Whether a row pin's answer is a Markdown artifact; `null` while it waits. */
function pinnedMarkdown(pin: ArtifactPinView | null): boolean | null {
  if (pin === null || pin.state === "pending") return null;
  return pin.state === "live" && isMarkdownArtifactKind(pin.row.artifact.kind);
}

interface SwitcherRowMenuItemsProps {
  readonly epicId: string;
  readonly isArtifact: boolean;
  /** Whether the menu is open: its content stays mounted while it closes. */
  readonly open: boolean;
  readonly input: Omit<RowMenuInput, "exportable" | "exportNested">;
}

/** The entries of a row whose export is read off the projected tree. */
function ProjectedRowMenuItems(props: SwitcherRowMenuItemsProps) {
  const { input, isArtifact } = props;
  const kind = useArtifactById(isArtifact ? input.nodeId : null)?.kind;
  const exportable = isArtifact && isMarkdownArtifactKind(kind);
  const exportNested = useEpicStore(
    (state: OpenEpicState) =>
      exportable && hasNestedMarkdownArtifacts(state, input.nodeId),
  );
  return (
    <SidebarDropdownMenuItems
      entries={rowMenuEntries({ ...input, exportable, exportNested }, true)}
    />
  );
}

/**
 * The entries of an artifact row of a task read through the index lane. The
 * open menu pins the row and asks the serving computer what the row's
 * subtree holds, and decides from both answers as they stand in the same
 * render, so no answer the menu has moved past removes an entry.
 */
function LaneArtifactMenuItems(
  props: SwitcherRowMenuItemsProps & {
    readonly session: ArtifactIndexSession;
  },
) {
  const { input, open } = props;
  const exportAvailable = useIndexArtifactExportAvailable(props.session);
  const pin = useArtifactPin(open ? input.nodeId : null, "row");
  const exportable = useRemovedWhileOpen(pinnedMarkdown(pin), open);
  const descendants = useEpicIndexSubtreeDescendants({
    session: props.session,
    client: useEpicSessionHostClient(),
    epicId: props.epicId,
    artifactId: open && exportable !== false ? input.nodeId : null,
  });
  const exportNested = useRemovedWhileOpen(
    laneNestedOffer(exportable, descendants),
    open,
  );
  return (
    <SidebarDropdownMenuItems
      entries={rowMenuEntries(
        { ...input, exportable, exportNested },
        exportAvailable,
      )}
    />
  );
}

/**
 * The row's menu entries, rendered inside its menu content: that mounts only
 * while the menu is open or closing, so what the entries read is read for
 * that menu alone. Only an artifact row of a task read through the index
 * lane asks the serving computer anything, and only while the menu is open.
 */
function SwitcherRowMenuItems(props: SwitcherRowMenuItemsProps) {
  const session = useArtifactIndexSession();
  return session === null || !props.isArtifact ? (
    <ProjectedRowMenuItems {...props} />
  ) : (
    <LaneArtifactMenuItems {...props} session={session} />
  );
}

/**
 * The per-row "…" actions for the switcher's flat lists: Rename + Delete for
 * agents/artifacts (delete confirmed), Rename + Close for PTY terminals (Close
 * is immediate, matching desktop parity), and Export ahead of those on an
 * artifact row - the phone has no hover or right-click, so this menu is the
 * only way to reach the desktop sidebar's export items. Reuses the exact
 * desktop mutation hooks and the shared row-menu item renderer. Export is a
 * read, so an artifact row keeps its menu for a viewer with Rename and Delete
 * disabled, as the desktop row does; every other kind is editor-gated (a
 * viewer gets no menu at all, so no dead-end mutations). Delete also closes
 * the item's open canvas tile so the mobile view never lands on a dead tile.
 */
export function SwitcherRowActions(props: SwitcherRowActionsProps) {
  const canMutate = isEditableRole(useEpicPermissionRole());
  if (!canMutate && props.kind !== "artifact") return null;
  // Keyed on the role so a change of access remounts the row's actions: a
  // dialog opened as an editor is gone for good once access is lost, rather
  // than staying submittable or reappearing on its own if access comes back.
  return (
    <SwitcherRowActionsGate
      key={canMutate ? "editor" : "viewer"}
      {...props}
      canMutate={canMutate}
    />
  );
}

/**
 * The "…" alone until it is pressed. The body behind it is a menu root, two
 * dialogs and every mutation hook a row might need, and a list draws one of
 * these per row: on a task with a thousand artifacts that is what the switcher
 * spent most of its seconds mounting. The sidebar's first-use mount hook opens
 * the body on the press itself and replays a keyboard open on the mounted
 * trigger, so the first press behaves as the trigger would have, focus on the
 * first item included.
 */
function SwitcherRowActionsGate(
  props: SwitcherRowActionsProps & { readonly canMutate: boolean },
) {
  const {
    mounted,
    open,
    setOpen,
    triggerIdProps,
    triggerRef,
    onPointerDown,
    onKeyDown,
    onClick,
  } = useSidebarRowDropdownMount(false);
  const trigger = (
    <Button
      type="button"
      variant="muted"
      size="icon-sm"
      ref={triggerRef}
      {...triggerIdProps}
      aria-label={`Actions for ${props.name}`}
      aria-haspopup="menu"
      aria-expanded={open}
      data-state={open ? "open" : "closed"}
      data-slot="dropdown-menu-trigger"
      data-testid={`switcher-more-${props.nodeId}`}
      className="shrink-0"
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onClick={onClick}
    >
      <MoreHorizontal className="size-4" />
    </Button>
  );
  if (!mounted) return trigger;
  const bodyProps = {
    ...props,
    trigger,
    triggerRef,
    open,
    onOpenChange: setOpen,
  };
  if (props.kind !== "artifact") {
    return <SwitcherRowActionsBody {...bodyProps} exportArtifacts={null} />;
  }
  return (
    <ArtifactRowExport epicId={props.epicId} artifactId={props.nodeId}>
      {(exportArtifacts) => (
        <SwitcherRowActionsBody
          {...bodyProps}
          exportArtifacts={exportArtifacts}
        />
      )}
    </ArtifactRowExport>
  );
}

function SwitcherRowActionsBody(
  props: SwitcherRowActionsProps & {
    readonly canMutate: boolean;
    readonly trigger: ReactElement;
    readonly triggerRef: RefObject<HTMLButtonElement | null>;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly exportArtifacts: ArtifactRowExportAction | null;
  },
) {
  const { epicId, tabId, kind, nodeId, name, canMutate, trigger, open } = props;
  const [renameOpen, setRenameOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [returnFocusTo, setReturnFocusTo] = useState<HTMLElement | null>(null);
  const onMenuCloseAutoFocus = useMenuAnchorHold(open);
  useOverlayAnchorHold(renameOpen || confirmOpen);

  // Rename and Delete both reach `ChatRegistryWriter` for a chat row, each
  // gated on the host it is sent to. `"artifact"` and `"terminal"` rows are
  // never chats.
  const renameRoute = useChatWriteRoute(
    kind === "chat",
    nodeId,
    "epic.renameChat",
  );
  const deleteRoute = useChatWriteRoute(
    kind === "chat",
    nodeId,
    "epic.deleteChat",
  );
  const deleteChat = useEpicDeleteChat();
  const ownerHostId = useEpicNodeHostId(nodeId);
  const sessionHostId = useEpicSessionHostId();
  const mutationHostId = ownerHostId ?? sessionHostId;
  const rename = useSwitcherRename(epicId, mutationHostId);
  const epicHandle = useOpenEpicHandle();
  const artifactRenameId = kind === "artifact" ? nodeId : null;
  const renameBusy = useWriteFieldBusy(epicHandle, "rename", artifactRenameId);
  const deleteArtifact = useEpicDeleteArtifact(nodeId);
  const { exportArtifacts } = props;
  const isArtifact = kind === "artifact";
  const indexSession = useArtifactIndexSession();
  const laneDeleteSession = isArtifact ? indexSession : null;
  const restoreAvailable = useDeletedArtifactsAvailable(sessionHostId);
  // The sentence the sidebar row gives for the same tree, and subscribed to
  // its ANSWER as the sidebar rows are. `useShallow` is required, not
  // decorative: the selector mints a fresh object each call.
  const deleteDisclosure = useEpicStore(
    useShallow((state: OpenEpicState) => ({
      ...(isArtifact
        ? describeTreeDeleteDisclosure({
            kind: "artifact",
            selectedCount: 1,
            descendantsByKind:
              laneDeleteSession === null
                ? selectionDescendantCounts(state.tree, [nodeId])
                : null,
            restoreAvailable,
          })
        : describeTreeDeleteDisclosure({
            tree: state.tree,
            kind: "agent",
            includeNestedAgents: false,
            nodeIds: [nodeId],
            nestedAgentsKnown: selectNestedAgentsKnown(state),
          })),
      confirmedArtifacts:
        confirmOpen && isArtifact && laneDeleteSession === null
          ? state.artifacts
          : null,
    })),
  );
  const { confirmedArtifacts } = deleteDisclosure;
  // The row's terminal lives on the host the switcher LISTS (the Epic
  // session's), so kill goes to that same client - never the ambient one.
  const killTerminal = useTerminalKillFor(
    useEpicSessionHostClient(),
    "Couldn't close the terminal.",
    true,
  );

  const navigateNested = useEpicNestedFocusNavigation();
  const prepareCloseCanvasTabFocusTarget = useEpicCanvasStore(
    (s) => s.prepareCloseCanvasTabFocusTarget,
  );

  // Deleting/closing an item that is open must also close its canvas tile, or
  // the single mobile tile view would keep rendering a now-dead tile.
  const closeOpenTile = useCallback(() => {
    const found =
      kind === "artifact"
        ? findOpenArtifactInTab(tabId, nodeId)
        : findOpenTileInTab(tabId, {
            id: nodeId,
            type: kind,
            hostId: mutationHostId,
          });
    if (found === null) return;
    navigateNested(
      epicId,
      tabId,
      () =>
        prepareCloseCanvasTabFocusTarget(tabId, found.paneId, found.instanceId),
      "user",
    );
  }, [
    epicId,
    kind,
    mutationHostId,
    nodeId,
    navigateNested,
    prepareCloseCanvasTabFocusTarget,
    tabId,
  ]);

  const submitRename = useCallback(
    (title: string) => {
      if (readWriteFieldBusy(epicHandle, "rename", artifactRenameId)) return;
      rename(kind, nodeId, title);
      setRenameOpen(false);
    },
    [artifactRenameId, epicHandle, kind, nodeId, rename],
  );

  const confirmDelete = useCallback(() => {
    if (laneDeleteSession !== null) return;
    if (kind === "chat")
      deleteChat.mutate({ epicId, chatId: nodeId, hostId: mutationHostId });
    else if (kind === "artifact")
      deleteArtifact.mutate(
        {
          epicId,
          artifactId: nodeId,
          ...captureDeleteConfirmation({
            taskId: epicId,
            artifactId: nodeId,
            artifacts: confirmedArtifacts,
          }),
        },
        { onSuccess: closeOpenTile },
      );
    setConfirmOpen(false);
  }, [
    closeOpenTile,
    confirmedArtifacts,
    deleteArtifact,
    deleteChat,
    epicId,
    kind,
    laneDeleteSession,
    nodeId,
    mutationHostId,
  ]);

  // Terminal "Close" terminates the PTY immediately (no confirm - desktop
  // parity), closing the open tile first so the action is mount-independent.
  const closeTerminal = useCallback(() => {
    if (killTerminal.isPending) return;
    closeOpenTile();
    killTerminal.mutate({ sessionId: nodeId });
  }, [closeOpenTile, killTerminal, nodeId]);

  const isTerminal = kind === "terminal";
  const deletePending = deleteChat.isPending || deleteArtifact.isPending;

  const openDialog = (setOpen: (open: boolean) => void): void => {
    setReturnFocusTo(props.triggerRef.current);
    setOpen(true);
  };
  const menuInput: SwitcherRowMenuItemsProps["input"] = {
    nodeId,
    kind,
    canMutate,
    renameRoute,
    deleteRoute,
    renameBusy,
    exportPending: exportArtifacts?.isPending ?? false,
    closePending: killTerminal.isPending,
    onExport: (format, includeNested) =>
      exportArtifacts?.mutate({
        artifacts: [{ id: nodeId, title: name }],
        format,
        archive: includeNested,
        archiveTitle: includeNested ? name : null,
        includeNested,
      }),
    onRename: () => {
      if (!readWriteFieldBusy(epicHandle, "rename", artifactRenameId)) {
        openDialog(setRenameOpen);
      }
    },
    onDelete: isTerminal ? closeTerminal : () => openDialog(setConfirmOpen),
  };

  return (
    <>
      <DropdownMenu open={open} onOpenChange={props.onOpenChange}>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-max"
          onCloseAutoFocus={onMenuCloseAutoFocus}
        >
          <SwitcherRowMenuItems
            epicId={epicId}
            isArtifact={isArtifact}
            open={open}
            input={menuInput}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <SwitcherRenameDialog
        open={renameOpen}
        returnFocusTo={returnFocusTo}
        onOpenChange={setRenameOpen}
        title={RENAME_TITLE[kind]}
        initialValue={name}
        nodeId={nodeId}
        onSubmit={submitRename}
        submitDisabled={renameBusy}
      />
      {laneDeleteSession !== null ? (
        <LaneArtifactDeleteDialog
          session={laneDeleteSession}
          tabId={tabId}
          nodeId={nodeId}
          title={`Delete "${name}"?`}
          open={confirmOpen}
          returnFocusTo={returnFocusTo}
          onOpenChange={setConfirmOpen}
        />
      ) : null}
      {laneDeleteSession === null && !isTerminal ? (
        <ConfirmDestructiveDialog
          blockedReason={null}
          open={confirmOpen}
          returnFocusTo={returnFocusTo}
          onOpenChange={setConfirmOpen}
          title={`Delete "${name}"?`}
          description={deleteDisclosure.description}
          cascadeSummary={deleteDisclosure.cascadeSummary}
          cascadeNestedUnder={deleteDisclosure.cascadeNestedUnder}
          actionLabel="Delete"
          isPending={deletePending}
          onConfirm={confirmDelete}
        />
      ) : null}
    </>
  );
}

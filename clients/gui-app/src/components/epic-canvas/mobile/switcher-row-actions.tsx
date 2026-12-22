import {
  readWriteFieldBusy,
  useWriteFieldBusy,
} from "@/hooks/epic/use-write-field-busy";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import { useArtifactById } from "@/lib/epic-selectors";
import {
  useCallback,
  useImperativeHandle,
  useState,
  type ReactElement,
  type Ref,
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
  selectNestedAgentsKnown,
} from "@/lib/epic-tree-cascade";
import { useEpicStore } from "@/hooks/use-epic-store";
import { captureDeleteConfirmation } from "@/stores/epics/open-epic/runtime/epic-write-adoption-baseline";
import { useEpicDeleteChat } from "@/hooks/epic/use-epic-chat-mutations";
import { useChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import {
  CHAT_NOT_ADOPTED_COPY,
  type ChatWriteRoute,
} from "@/stores/epics/open-epic/chat-write-routing";
import { useEpicExportArtifacts } from "@/hooks/epic/use-epic-export-artifacts-mutation";
import { hasNestedMarkdownArtifacts } from "@/lib/artifacts/artifact-export-selection";
import { useEpicDeleteArtifact } from "@/hooks/epic/use-epic-node-mutations";
import type { ArtifactExportFormat } from "@/lib/artifacts/artifact-export";
import { useTerminalKillFor } from "@/hooks/terminal/use-terminal-kill-for-mutation";
import type { SwitcherRowMenuHandle } from "@/components/epic-canvas/mobile/switcher-row-menu-press";
import { useDeletedArtifactsAvailable } from "@/hooks/epic/use-deleted-artifacts-available";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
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
  /**
   * Set where the row's own long press opens the menu (`SwitcherRowMenuPress`):
   * the row opens it through this, and no "…" is drawn. `null` draws the "…".
   */
  readonly pressHandle: Ref<SwitcherRowMenuHandle> | null;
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
  readonly canExport: boolean;
  readonly canExportNested: boolean;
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
  ): SidebarRowMenuEntry => ({
    kind: "item",
    id: includeNested ? `export-nested-${format}` : `export-${format}`,
    label: includeNested ? EXPORT_NESTED_LABELS[format] : EXPORT_LABELS[format],
    icon: <FileDown className="size-3.5" />,
    disabled: input.exportPending,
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
  return [
    ...(input.canExport
      ? [
          exportEntry("markdown", false),
          exportEntry("pdf", false),
          ...(input.canExportNested
            ? [exportEntry("markdown", true), exportEntry("pdf", true)]
            : []),
          { kind: "separator" as const, id: "after-export" },
        ]
      : []),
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
 * The per-row "…" actions for the switcher's flat lists: Rename + Delete for
 * agents/artifacts (delete confirmed), Rename + Close for PTY terminals (Close
 * is immediate, matching desktop parity), and Export ahead of those on an
 * artifact row - this menu is the phone's only way to reach the desktop
 * sidebar's export items. Reuses the exact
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
 *
 * Where the row's long press opens the menu, the same trigger stays in the row
 * with nothing to see: a screen reader still finds "Actions for …" beside the
 * row and a keyboard still tabs to it. It takes no pointer, so every tap is the
 * row's, and opens from a key or from a click sent straight to it, as assistive
 * technology sends one. It is the row's height, at its end: the menu hangs from
 * it, so from the row.
 */
function SwitcherRowActionsGate(
  props: SwitcherRowActionsProps & { readonly canMutate: boolean },
) {
  const {
    mounted,
    open,
    setOpen,
    openMenu,
    triggerIdProps,
    triggerRef,
    onPointerDown,
    onKeyDown,
    onClick,
  } = useSidebarRowDropdownMount(false);
  // A menu a finger opened gives focus back to the trigger, and a browser may
  // call that focus visible: the row's ring stays off until focus moves on.
  const [ringOff, setRingOff] = useState(false);
  useImperativeHandle(props.pressHandle, () => ({
    open: (byTouch) => {
      setRingOff(byTouch);
      openMenu();
    },
  }));
  const triggerProps = {
    type: "button" as const,
    ref: triggerRef,
    ...triggerIdProps,
    "aria-label": `Actions for ${props.name}`,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open,
    "data-state": open ? "open" : "closed",
    "data-slot": "dropdown-menu-trigger",
    "data-testid": `switcher-more-${props.nodeId}`,
    onPointerDown,
    onKeyDown,
    onClick,
  };
  const trigger =
    props.pressHandle === null ? (
      <Button
        variant="muted"
        size="icon-sm"
        className="shrink-0"
        {...triggerProps}
      >
        <MoreHorizontal className="size-4" />
      </Button>
    ) : (
      <button
        data-row-press-trigger={ringOff ? "no-ring" : "ring"}
        className="pointer-events-none absolute inset-y-0 right-0 w-px outline-none"
        {...triggerProps}
        onKeyDown={(event) => {
          setRingOff(false);
          onKeyDown(event);
        }}
        // Radix's trigger opens on a pointerdown, which such a click may lack.
        onClick={openMenu}
        onBlur={() => {
          if (!open) setRingOff(false);
        }}
      />
    );
  if (!mounted) return trigger;
  return (
    <SwitcherRowActionsBody
      {...props}
      trigger={trigger}
      open={open}
      onOpenChange={setOpen}
    />
  );
}

function SwitcherRowActionsBody(
  props: SwitcherRowActionsProps & {
    readonly canMutate: boolean;
    readonly trigger: ReactElement;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  },
) {
  const { epicId, tabId, kind, nodeId, name, canMutate, trigger, open } = props;
  const [renameOpen, setRenameOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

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
  const exportArtifacts = useEpicExportArtifacts();
  const artifact = useArtifactById(nodeId);
  const restoreAvailable = useDeletedArtifactsAvailable(sessionHostId);
  // The sentence the sidebar row gives for the same tree, and subscribed to
  // its ANSWER as the sidebar rows are. `useShallow` is required, not
  // decorative: the selector mints a fresh object each call.
  const deleteDisclosure = useEpicStore(
    useShallow((state: OpenEpicState) => ({
      ...(kind === "artifact"
        ? describeTreeDeleteDisclosure({
            tree: state.tree,
            kind: "artifact",
            nodeIds: [nodeId],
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
        confirmOpen && kind === "artifact" ? state.artifacts : null,
    })),
  );
  const { confirmedArtifacts } = deleteDisclosure;
  // Document export requires a Markdown body.
  const canExport =
    kind === "artifact" && isMarkdownArtifactKind(artifact?.kind);
  const canExportNested = useEpicStore(
    (state: OpenEpicState) =>
      canExport && hasNestedMarkdownArtifacts(state, nodeId),
  );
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

  const entries = rowMenuEntries({
    nodeId,
    kind,
    canMutate,
    renameRoute,
    deleteRoute,
    renameBusy,
    canExport,
    canExportNested,
    exportPending: exportArtifacts.isPending,
    closePending: killTerminal.isPending,
    onExport: (format, includeNested) =>
      exportArtifacts.mutate({
        artifacts: [{ id: nodeId, title: name }],
        format,
        archive: includeNested,
        archiveTitle: includeNested ? name : null,
        includeNested,
      }),
    onRename: () => {
      if (!readWriteFieldBusy(epicHandle, "rename", artifactRenameId)) {
        setRenameOpen(true);
      }
    },
    onDelete: isTerminal ? closeTerminal : () => setConfirmOpen(true),
  });

  return (
    <>
      <DropdownMenu open={open} onOpenChange={props.onOpenChange}>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max">
          <SidebarDropdownMenuItems entries={entries} />
        </DropdownMenuContent>
      </DropdownMenu>
      <SwitcherRenameDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        title={RENAME_TITLE[kind]}
        initialValue={name}
        nodeId={nodeId}
        onSubmit={submitRename}
        submitDisabled={renameBusy}
      />
      {isTerminal ? null : (
        <ConfirmDestructiveDialog
          blockedReason={null}
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title={`Delete "${name}"?`}
          description={deleteDisclosure.description}
          cascadeSummary={deleteDisclosure.cascadeSummary}
          cascadeNestedUnder={deleteDisclosure.cascadeNestedUnder}
          actionLabel="Delete"
          isPending={deletePending}
          onConfirm={confirmDelete}
        />
      )}
    </>
  );
}

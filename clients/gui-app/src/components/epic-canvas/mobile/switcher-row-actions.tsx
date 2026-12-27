import { beginArtifactDeletionCards } from "@/lib/artifacts/own-artifact-deletion-cards";
import { useRefreshArtifactMembership } from "@/hooks/epic/use-refresh-artifact-membership";
import { useConfirmedArtifactRow } from "@/hooks/epic/use-confirmed-artifact-row";
import {
  artifactRenameRefused,
  useArtifactRenameRefused,
  useOpenedArtifact,
} from "@/hooks/epic/use-opened-artifact";
import { useRenameEditor } from "@/hooks/epic/use-rename-editor";
import {
  projectionDisplaysArtifactRecords,
  projectionHasCurrentArtifactMembership,
} from "@/lib/registries/artifact-index-seam";
import {
  readWriteFieldBusy,
  useWriteFieldBusy,
} from "@/hooks/epic/use-write-field-busy";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { ArtifactShareDialog } from "@/components/epic-canvas/artifact-share/artifact-share-dialog";
import { useArtifactShareMenuEntry } from "@/components/epic-canvas/artifact-share/use-artifact-share-menu-entry";
import {
  chatDeleteTitle,
  type ChatTitleKind,
} from "@/lib/bots-in-tasks/chat-title-kind";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import { useArtifactById } from "@/lib/epic-selectors";
import { useCallback, useState, type Ref } from "react";
import { useShallow } from "zustand/react/shallow";
import { FileDown, Pencil, Trash2 } from "lucide-react";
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
import { isEditableRole } from "@/lib/epic-permissions";
import {
  ARTIFACT_DELETE_WAITING_FOR_LIST,
  describeTreeDeleteDisclosure,
  selectionDescendantCounts,
  selectNestedAgentsKnown,
  type ArtifactDescendantCounts,
} from "@/lib/epic-tree-cascade";
import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
import { artifactSubtreeIds } from "@/stores/epics/open-epic/artifact-record";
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
import { useIndexArtifactExportAvailability } from "@/hooks/epic/use-index-artifact-export";
import {
  countsNestedMarkdown,
  hasNestedMarkdownArtifacts,
} from "@/lib/artifacts/artifact-export-selection";
import { LaneArtifactDeleteDialog } from "@/components/epic-canvas/sidebar/lane-artifact-delete-dialog";
import { SidebarDialogMount } from "@/components/epic-canvas/sidebar/lazy-sidebar-confirm-dialog";
import { useRemovedWhileOpen } from "@/components/epic-canvas/sidebar/use-removed-while-open";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { ArtifactPinView } from "@/stores/epics/artifact-index/use-artifact-pin";
import { useEpicDeleteArtifact } from "@/hooks/epic/use-epic-node-mutations";
import type { ArtifactExportFormat } from "@/lib/artifacts/artifact-export";
import { useTerminalKillFor } from "@/hooks/terminal/use-terminal-kill-for-mutation";
import {
  SwitcherRowMenuGate,
  type SwitcherRowMenu,
} from "@/components/epic-canvas/mobile/switcher-row-menu-gate";
import type { SwitcherRowMenuHandle } from "@/components/epic-canvas/mobile/switcher-row-menu-press";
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
import type { LaneWriteBaseline } from "@/stores/epics/open-epic/runtime/epic-write-command";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";

interface SwitcherRowActionsProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly kind: SwitcherRowKind;
  /** Content id: the node id for chats/artifacts, the session id for a PTY. */
  readonly nodeId: string;
  readonly name: string;
  /** An artifact row's type, `null` for a chat or a terminal. */
  readonly artifactType: string | null;
  /** Set unless the row knows the index answered `name` in its present confirmation. */
  readonly nameUnconfirmed?: boolean;
  readonly rowBaseline?: LaneWriteBaseline;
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
  /** Rename is disabled: one is in flight, or the artifact is gone. */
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
  exportAvailable: { readonly single: boolean; readonly nested: boolean },
  shareEntries: ReadonlyArray<SidebarRowMenuEntry>,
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
    disabled:
      input.exportPending ||
      !(includeNested ? exportAvailable.nested : exportAvailable.single) ||
      !known,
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
  const outward = [
    ...shareEntries,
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
        ]),
  ];
  return [
    ...outward,
    ...(outward.length === 0
      ? []
      : [{ kind: "separator" as const, id: "after-export" }]),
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
  readonly renameIdentity: LaneArtifactIdentity | null;
}

interface SwitcherRowEntriesProps extends SwitcherRowMenuItemsProps {
  readonly shareEntries: ReadonlyArray<SidebarRowMenuEntry>;
}

/** The entries of a row whose export is read off the projected tree. */
function ProjectedRowMenuItems(props: SwitcherRowEntriesProps) {
  const { input, isArtifact } = props;
  const kind = useArtifactById(isArtifact ? input.nodeId : null)?.kind;
  const exportable = isArtifact && isMarkdownArtifactKind(kind);
  const exportNested = useEpicStore(
    (state: OpenEpicState) =>
      exportable && hasNestedMarkdownArtifacts(state, input.nodeId),
  );
  return (
    <SidebarDropdownMenuItems
      entries={rowMenuEntries(
        { ...input, exportable, exportNested },
        { single: true, nested: true },
        props.shareEntries,
      )}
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
  props: SwitcherRowEntriesProps & {
    readonly session: ArtifactIndexSession;
  },
) {
  const { input, open } = props;
  const active = useArtifactIndexSession() === props.session;
  const availability = useIndexArtifactExportAvailability(props.session);
  const { pin, confirmed } = useConfirmedArtifactRow(
    props.session,
    open ? input.nodeId : null,
  );
  const refused = useArtifactRenameRefused(
    props.session,
    input.nodeId,
    props.renameIdentity,
  );
  const exportable = useRemovedWhileOpen(pinnedMarkdown(pin), open);
  const descendants = useEpicIndexSubtreeDescendants({
    session: active ? props.session : null,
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
        {
          ...input,
          canMutate: active && input.canMutate,
          renameBusy: refused || input.renameBusy,
          exportable,
          exportNested,
        },
        {
          single: active && availability.body && confirmed,
          // A closing menu lets the row go and keeps its look.
          nested: active && availability.plan && (!open || confirmed),
        },
        props.shareEntries,
      )}
    />
  );
}

/**
 * The row's menu entries, rendered inside its menu content: that mounts only
 * while the menu is open or closing, so what the entries read is read for
 * that menu alone. Only an artifact row asks the serving computer anything,
 * and only while the menu is open.
 */
function SwitcherRowMenuItems(
  props: SwitcherRowMenuItemsProps & {
    readonly artifactType: string | null;
    readonly onShare: () => void;
  },
) {
  const { artifactType, onShare, ...items } = props;
  const session = useArtifactIndexDisplaySession();
  const shareEntries = useArtifactShareMenuEntry({
    epicId: items.epicId,
    artifactId: items.input.nodeId,
    artifactType,
    menuOpen: items.open,
    testIdPrefix: "switcher",
    onShare,
  });
  return session === null || !items.isArtifact ? (
    <ProjectedRowMenuItems {...items} shareEntries={shareEntries} />
  ) : (
    <LaneArtifactMenuItems
      {...items}
      shareEntries={shareEntries}
      session={session}
    />
  );
}

/**
 * The per-row "…" actions for the switcher's flat lists: Rename + Delete for
 * agents/artifacts (delete confirmed), Rename + Close for PTY terminals (Close
 * is immediate, matching desktop parity), and Share and Export ahead of
 * those on an artifact row - this menu is the phone's only way to reach the
 * desktop sidebar's export items. Reuses the exact
 * desktop mutation hooks and the shared row-menu item renderer. Export is a
 * read, so an artifact row keeps its menu for a viewer with Rename and Delete
 * disabled, as the desktop row does; every other kind is editor-gated (a
 * viewer gets no menu at all, so no dead-end mutations). Delete also closes
 * the item's open canvas tile so the mobile view never lands on a dead tile.
 */
export function SwitcherRowActions(props: SwitcherRowActionsProps) {
  const canMutate = isEditableRole(useEpicPermissionRole());
  const renameIdentity = props.rowBaseline?.identity ?? null;
  const session = useArtifactIndexDisplaySession();
  const projected = useMaybeEpicStore(
    projectionDisplaysArtifactRecords,
    projectionDisplaysArtifactRecords(null),
  );
  if (props.kind === "artifact" && session === null && !projected) return null;
  if (!canMutate && props.kind !== "artifact") return null;
  // Keyed on the role so a change of access remounts the row's actions: a
  // dialog opened as an editor is gone for good once access is lost, rather
  // than staying submittable or reappearing on its own if access comes back.
  return (
    <SwitcherRowMenuGate
      key={canMutate ? "editor" : "viewer"}
      nodeId={props.nodeId}
      name={props.name}
      pressHandle={props.pressHandle}
    >
      {(menu) =>
        props.kind !== "artifact" ? (
          <SwitcherRowActionsBody
            {...props}
            {...menu}
            canMutate={canMutate}
            deleteTitle={null}
            renameIdentity={renameIdentity}
            exportArtifacts={null}
          />
        ) : (
          <ArtifactRowExport epicId={props.epicId} artifactId={props.nodeId}>
            {(exportArtifacts) => (
              <SwitcherRowActionsBody
                {...props}
                {...menu}
                canMutate={canMutate}
                deleteTitle={props.nameUnconfirmed === true ? null : props.name}
                renameIdentity={renameIdentity}
                exportArtifacts={exportArtifacts}
              />
            )}
          </ArtifactRowExport>
        )
      }
    </SwitcherRowMenuGate>
  );
}

function switcherDeleteTitle(kind: ChatTitleKind | null, name: string) {
  return kind === null ? `Delete "${name}"?` : chatDeleteTitle(kind, name);
}

function SwitcherRowActionsBody(
  props: SwitcherRowActionsProps &
    SwitcherRowMenu & {
      readonly canMutate: boolean;
      readonly deleteTitle: string | null;
      readonly renameIdentity: LaneArtifactIdentity | null;
      readonly exportArtifacts: ArtifactRowExportAction | null;
    },
) {
  const { epicId, tabId, kind, nodeId, name, canMutate, trigger, open } = props;
  const {
    isOpen: renameOpen,
    isSent: renameSent,
    refusedDraft,
    setOpen: setRenameOpen,
    send: sendRename,
  } = useRenameEditor();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [returnFocusTo, setReturnFocusTo] = useState<HTMLElement | null>(null);
  const onMenuCloseAutoFocus = useMenuAnchorHold(open);
  useOverlayAnchorHold(renameOpen || renameSent || confirmOpen || shareOpen);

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
  const indexSession = useArtifactIndexDisplaySession();
  const laneDeleteSession = isArtifact ? indexSession : null;
  const closeRename = useCallback(() => setRenameOpen(false), [setRenameOpen]);
  // The dialog keeps its draft through a hold. Save waits for the index.
  const { writable: renameAvailable, openedOn } = useOpenedArtifact({
    session: laneDeleteSession,
    nodeId,
    fromRow: true,
    rowBaseline: props.rowBaseline,
    open: renameOpen || renameSent,
    onEnded: closeRename,
  });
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
      chatKind:
        confirmOpen && kind === "chat" ? chatTitleKindIn(state, nodeId) : null,
      blockedReason:
        confirmOpen &&
        isArtifact &&
        !projectionHasCurrentArtifactMembership(state)
          ? ARTIFACT_DELETE_WAITING_FOR_LIST
          : null,
      confirmedArtifacts:
        confirmOpen && isArtifact && laneDeleteSession === null
          ? state.artifacts
          : null,
    })),
  );
  const { confirmedArtifacts } = deleteDisclosure;
  useRefreshArtifactMembership(confirmedArtifacts !== null);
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
  const markArtifactSelfDeleted = useEpicCanvasStore(
    (s) => s.markArtifactSelfDeleted,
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
      if (
        !renameAvailable ||
        readWriteFieldBusy(epicHandle, "rename", artifactRenameId)
      )
        return;
      if (kind === "artifact") {
        rename(kind, nodeId, title, {
          openedOn,
          settled: sendRename(title),
        });
        return;
      }
      rename(kind, nodeId, title, null);
      setRenameOpen(false);
    },
    [
      artifactRenameId,
      epicHandle,
      kind,
      nodeId,
      openedOn,
      rename,
      renameAvailable,
      sendRename,
      setRenameOpen,
    ],
  );

  const confirmDelete = useCallback(() => {
    if (
      laneDeleteSession !== null ||
      (kind === "artifact" &&
        !projectionHasCurrentArtifactMembership(epicHandle.store.getState()))
    )
      return;
    if (kind === "chat")
      deleteChat.mutate({ epicId, chatId: nodeId, hostId: mutationHostId });
    else if (kind === "artifact") {
      const selfDeletedIds = artifactSubtreeIds(
        confirmedArtifacts ?? epicHandle.store.getState().artifacts,
        nodeId,
      );
      const cards = beginArtifactDeletionCards(
        tabId,
        selfDeletedIds,
        epicHandle,
      );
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
        {
          onSuccess: () => {
            cards.acknowledge();
            selfDeletedIds.forEach(markArtifactSelfDeleted);
            closeOpenTile();
          },
          onError: cards.release,
        },
      );
    }
    setConfirmOpen(false);
  }, [
    closeOpenTile,
    confirmedArtifacts,
    deleteArtifact,
    deleteChat,
    epicHandle,
    epicId,
    kind,
    laneDeleteSession,
    markArtifactSelfDeleted,
    nodeId,
    mutationHostId,
    tabId,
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
      if (
        !readWriteFieldBusy(epicHandle, "rename", artifactRenameId) &&
        !artifactRenameRefused(laneDeleteSession, nodeId, props.renameIdentity)
      ) {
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
            renameIdentity={props.renameIdentity}
            artifactType={props.artifactType}
            onShare={() => openDialog(setShareOpen)}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <SwitcherRenameDialog
        open={renameOpen}
        returnFocusTo={returnFocusTo}
        onOpenChange={setRenameOpen}
        title={RENAME_TITLE[kind]}
        initialValue={name}
        draft={refusedDraft}
        nodeId={nodeId}
        onSubmit={submitRename}
        submitDisabled={!renameAvailable || renameBusy}
      />
      <SidebarDialogMount open={shareOpen}>
        <ArtifactShareDialog
          epicId={epicId}
          artifactId={nodeId}
          title={name}
          open={shareOpen}
          onOpenChange={setShareOpen}
          returnFocusTo={returnFocusTo}
        />
      </SidebarDialogMount>
      {laneDeleteSession !== null ? (
        <LaneArtifactDeleteDialog
          session={laneDeleteSession}
          tabId={tabId}
          nodeId={nodeId}
          name={props.deleteTitle}
          titleOf={(current) => `Delete "${current}"?`}
          open={confirmOpen}
          returnFocusTo={returnFocusTo}
          onOpenChange={setConfirmOpen}
        />
      ) : null}
      {laneDeleteSession === null && !isTerminal ? (
        <ConfirmDestructiveDialog
          blockedReason={deleteDisclosure.blockedReason}
          open={confirmOpen}
          returnFocusTo={returnFocusTo}
          onOpenChange={setConfirmOpen}
          title={switcherDeleteTitle(deleteDisclosure.chatKind, name)}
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

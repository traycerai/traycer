import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { useConfirmedArtifactRow } from "@/hooks/epic/use-confirmed-artifact-row";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { projectionDisplaysArtifactRecords } from "@/lib/registries/artifact-index-seam";
import { useContext } from "react";
import { FileDown, Pencil, Trash2 } from "lucide-react";
import { useArtifactShareMenuEntry } from "@/components/epic-canvas/artifact-share/use-artifact-share-menu-entry";
import { RowMenuOpenContext } from "@/components/epic-canvas/sidebar/row-menu-open-context";
import {
  SidebarContextMenuItems,
  SidebarDropdownMenuItems,
  type SidebarRowMenuEntry,
} from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { useRemovedWhileOpen } from "@/components/epic-canvas/sidebar/use-removed-while-open";
import { useSidebarCopyIdMenuEntry } from "@/components/epic-canvas/sidebar/use-sidebar-copy-id-menu-entry";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useArtifactRenameRefused } from "@/hooks/epic/use-opened-artifact";
import { useEpicIndexSubtreeDescendants } from "@/hooks/epic/use-epic-index-subtree-descendants";
import type { EpicExportArtifactsInput } from "@/hooks/epic/use-epic-export-artifacts-mutation";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useIndexArtifactExportAvailability } from "@/hooks/epic/use-index-artifact-export";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  countsNestedMarkdown,
  hasNestedMarkdownArtifacts,
} from "@/lib/artifacts/artifact-export-selection";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type { ArtifactPinView } from "@/stores/epics/artifact-index/use-artifact-pin";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";

export interface ArtifactRowMenuInput {
  readonly epicId: string;
  readonly nodeId: string;
  readonly nodeName: string;
  /** The row is a Markdown artifact, the only kind a document export takes. */
  readonly markdown: boolean;
  readonly artifactType: string;
  readonly canMutate: boolean;
  /** Rename is disabled: one is in flight, or the artifact is gone. */
  readonly renameBusy: boolean;
  readonly renameIdentity?: LaneArtifactIdentity | null;
  /** The row's export runs; the row holds it, so it outlasts the menu. */
  readonly exportPending: boolean;
  readonly onExport: (input: EpicExportArtifactsInput) => void;
  readonly onShare: () => void;
  readonly onStartRename: () => void;
  readonly onPerformDelete: () => void;
}

interface RowMenuItemsProps {
  readonly input: ArtifactRowMenuInput;
  readonly surface: "context" | "dropdown";
}

/**
 * The row's entries. `nested` says whether a nested export would carry a
 * Markdown artifact besides the row, or is `null` while that is not known.
 */
function RowMenuEntries(
  props: RowMenuItemsProps & {
    readonly nested: boolean | null;
    readonly exportAvailable: boolean;
    readonly nestedExportAvailable: boolean;
  },
) {
  const entries = useArtifactRowMenuEntries(
    props.input,
    props.nested,
    props.exportAvailable,
    props.nestedExportAvailable,
  );
  return props.surface === "context" ? (
    <SidebarContextMenuItems entries={entries} />
  ) : (
    <SidebarDropdownMenuItems entries={entries} />
  );
}

function useArtifactRowMenuEntries(
  input: ArtifactRowMenuInput,
  nested: boolean | null,
  exportAvailable: boolean,
  nestedExportAvailable: boolean,
): ReadonlyArray<SidebarRowMenuEntry> {
  const {
    nodeId,
    nodeName,
    markdown,
    canMutate,
    renameBusy,
    exportPending,
    onExport,
    onStartRename,
    onPerformDelete,
  } = input;
  const exportDisabled = exportPending || !exportAvailable;
  const copyIdEntry = useSidebarCopyIdMenuEntry(nodeId);
  const shareEntries = useArtifactShareMenuEntry({
    epicId: input.epicId,
    artifactId: nodeId,
    artifactType: input.artifactType,
    menuOpen: useContext(RowMenuOpenContext),
    testIdPrefix: "epic-sidebar",
    onShare: input.onShare,
  });
  const exportOne = (format: "markdown" | "pdf"): void => {
    onExport({
      artifacts: [{ id: nodeId, title: nodeName }],
      format,
      archive: false,
      archiveTitle: null,
      includeNested: false,
    });
  };
  const exportNested = (format: "markdown" | "pdf"): void => {
    onExport({
      artifacts: [{ id: nodeId, title: nodeName }],
      format,
      archive: true,
      archiveTitle: nodeName,
      includeNested: true,
    });
  };
  const exportIcon = exportPending ? (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant={undefined}
    />
  ) : (
    <FileDown className="size-3.5" />
  );
  // Markdown/PDF exports require a Markdown body.
  const exportEntries: SidebarRowMenuEntry[] = markdown
    ? [
        {
          kind: "item",
          id: "export-markdown",
          label: "Export as Markdown",
          icon: exportIcon,
          disabled: exportDisabled,
          disabledTooltip: null,
          variant: "default",
          testIds: {
            dropdown: `epic-sidebar-export-markdown-${nodeId}`,
            context: `epic-sidebar-context-export-markdown-${nodeId}`,
          },
          onSelect: () => exportOne("markdown"),
        },
        {
          kind: "item",
          id: "export-pdf",
          label: "Export as PDF",
          icon: exportIcon,
          disabled: exportDisabled,
          disabledTooltip: null,
          variant: "default",
          testIds: {
            dropdown: `epic-sidebar-export-pdf-${nodeId}`,
            context: `epic-sidebar-context-export-pdf-${nodeId}`,
          },
          onSelect: () => exportOne("pdf"),
        },
        // Present but not pressable while the answer is awaited, so the
        // entries never appear in a menu already open.
        ...(nested === false
          ? []
          : (["markdown", "pdf"] as const).map(
              (format): SidebarRowMenuEntry => ({
                kind: "item",
                id: `export-nested-${format}`,
                label:
                  format === "markdown"
                    ? "Export with nested artifacts as Markdown ZIP"
                    : "Export with nested artifacts as PDF ZIP",
                icon: exportIcon,
                disabled:
                  exportPending || !nestedExportAvailable || nested === null,
                disabledTooltip: null,
                variant: "default",
                testIds: {
                  dropdown: `epic-sidebar-export-nested-${format}-${nodeId}`,
                  context: `epic-sidebar-context-export-nested-${format}-${nodeId}`,
                },
                onSelect: () => exportNested(format),
              }),
            )),
      ]
    : [];
  const outward = [...shareEntries, ...exportEntries];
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
      disabled: !canMutate || renameBusy,
      disabledTooltip: null,
      variant: "default",
      testIds: {
        dropdown: `epic-sidebar-rename-${nodeId}`,
        context: `epic-sidebar-context-rename-${nodeId}`,
      },
      onSelect: onStartRename,
    },
    copyIdEntry,
    { kind: "separator", id: "before-delete" },
    {
      kind: "item",
      id: "delete",
      label: "Delete",
      icon: <Trash2 className="size-3.5" />,
      disabled: !canMutate,
      disabledTooltip: null,
      variant: "destructive",
      testIds: {
        dropdown: `epic-sidebar-delete-${nodeId}`,
        context: `epic-sidebar-context-delete-${nodeId}`,
      },
      onSelect: onPerformDelete,
    },
  ];
}

/** The row's entries, with what a nested export carries read off the tree. */
function TreeArtifactRowMenuItems(props: RowMenuItemsProps) {
  const { nodeId, markdown } = props.input;
  const nested = useEpicStore(
    (state) => markdown && hasNestedMarkdownArtifacts(state, nodeId),
  );
  return (
    <RowMenuEntries
      {...props}
      nested={nested}
      exportAvailable
      nestedExportAvailable
    />
  );
}

function isPinnedMarkdown(pin: ArtifactPinView | null): boolean {
  return pin?.state === "live" && isMarkdownArtifactKind(pin.row.artifact.kind);
}

/**
 * The row's entries, with what a nested export carries asked of the computer
 * that serves a task read through the index lane.
 */
function LaneArtifactRowMenuItems(
  props: RowMenuItemsProps & {
    readonly session: ArtifactIndexSession;
    readonly renameIdentity: LaneArtifactIdentity | null;
  },
) {
  const { session, renameIdentity, ...items } = props;
  const active = useArtifactIndexSession() === session;
  const availability = useIndexArtifactExportAvailability(session);
  const { epicId, nodeId, markdown } = items.input;
  const open = useContext(RowMenuOpenContext);
  const artifactId = open && markdown ? nodeId : null;
  const { pin, confirmed } = useConfirmedArtifactRow(
    session,
    open ? nodeId : null,
  );
  const refused = useArtifactRenameRefused(session, nodeId, renameIdentity);
  const exportable = active && confirmed && isPinnedMarkdown(pin);
  const descendants = useEpicIndexSubtreeDescendants({
    session: active ? session : null,
    client: useEpicSessionHostClient(),
    epicId,
    artifactId,
  });
  let answered: boolean | null = false;
  if (markdown) {
    answered = descendants === null ? null : countsNestedMarkdown(descendants);
  }
  const nested = useRemovedWhileOpen(answered, open);
  // A closing menu lets the row go and keeps its look.
  const nestedReady = active && (!open || exportable);
  return (
    <RowMenuEntries
      {...items}
      input={{
        ...items.input,
        canMutate: active && items.input.canMutate,
        renameBusy: refused || items.input.renameBusy,
      }}
      nested={nested}
      exportAvailable={exportable ? availability.body : false}
      nestedExportAvailable={nestedReady ? availability.plan : false}
    />
  );
}

/**
 * An artifact row's menu entries, rendered inside its menu: the menu content
 * mounts only while the menu is open or closing, so what the entries read is
 * read for that menu alone, not for every row in the tree. The serving
 * computer is asked only while the menu is open (`RowMenuOpenContext`):
 * whether the artifact can be shared, and in a task read through the index
 * lane what an export would carry.
 */
export function ArtifactRowMenuItems(props: RowMenuItemsProps) {
  const session = useArtifactIndexDisplaySession();
  const projected = useMaybeEpicStore(
    projectionDisplaysArtifactRecords,
    projectionDisplaysArtifactRecords(null),
  );
  if (session === null && !projected) return null;
  return session === null ? (
    <TreeArtifactRowMenuItems {...props} />
  ) : (
    <LaneArtifactRowMenuItems
      {...props}
      session={session}
      renameIdentity={props.input.renameIdentity ?? null}
    />
  );
}

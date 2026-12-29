import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
import { hasNestedMarkdownArtifacts } from "@/lib/artifacts/artifact-export-selection";
import { useIndexArtifactNestedExportOffer } from "./use-index-artifact-nested-export-offer";
import { useConfirmedArtifactRow } from "@/hooks/epic/use-confirmed-artifact-row";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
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
import { useSidebarCopyIdMenuEntry } from "@/components/epic-canvas/sidebar/use-sidebar-copy-id-menu-entry";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useArtifactRenameRefused } from "@/hooks/epic/use-opened-artifact";
import type { EpicExportArtifactsInput } from "@/hooks/epic/use-epic-export-artifacts-mutation";
import { useIndexArtifactExportAvailable } from "@/hooks/epic/use-index-artifact-export";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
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
  readonly deletePending: boolean;
  readonly onExport: (input: EpicExportArtifactsInput) => void;
  readonly onShare: () => void;
  readonly onStartRename: () => void;
  readonly onPerformDelete: () => void;
}

interface RowMenuItemsProps {
  readonly input: ArtifactRowMenuInput;
  readonly surface: "context" | "dropdown";
}

function RowMenuEntries(
  props: RowMenuItemsProps & {
    readonly exportAvailable: boolean;
    readonly nested: boolean | null;
  },
) {
  const entries = useArtifactRowMenuEntries(
    props.input,
    props.exportAvailable,
    props.nested,
  );
  return props.surface === "context" ? (
    <SidebarContextMenuItems entries={entries} />
  ) : (
    <SidebarDropdownMenuItems entries={entries} />
  );
}

function useArtifactRowMenuEntries(
  input: ArtifactRowMenuInput,
  exportAvailable: boolean,
  nested: boolean | null,
): ReadonlyArray<SidebarRowMenuEntry> {
  const {
    nodeId,
    nodeName,
    markdown,
    canMutate,
    renameBusy,
    exportPending,
    deletePending,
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
                disabled: exportDisabled || nested === null,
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
      icon: deletePending ? (
        <AgentSpinningDots
          className={undefined}
          testId={`epic-sidebar-delete-menu-progress-${nodeId}`}
          variant={undefined}
        />
      ) : (
        <Trash2 className="size-3.5" />
      ),
      disabled: !canMutate || deletePending,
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

function TreeArtifactRowMenuItems(props: RowMenuItemsProps) {
  const { markdown, nodeId } = props.input;
  const nested = useEpicStore(
    (state) => markdown && hasNestedMarkdownArtifacts(state, nodeId),
  );
  return <RowMenuEntries {...props} exportAvailable nested={nested} />;
}

/**
 * The row actions on an indexed task. A pin supplies evidence for Rename.
 */
function LaneArtifactRowMenuItems(
  props: RowMenuItemsProps & {
    readonly session: ArtifactIndexSession;
    readonly renameIdentity: LaneArtifactIdentity | null;
  },
) {
  const { session, renameIdentity, ...items } = props;
  const active = useArtifactIndexSession() === session;
  const availability = useIndexArtifactExportAvailable(session);
  const { nodeId, markdown } = items.input;
  const open = useContext(RowMenuOpenContext);
  useConfirmedArtifactRow(session, open ? nodeId : null);
  const refused = useArtifactRenameRefused(session, nodeId, renameIdentity);
  const nested = useIndexArtifactNestedExportOffer(
    session,
    nodeId,
    markdown,
    open,
  );
  return (
    <RowMenuEntries
      {...items}
      input={{
        ...items.input,
        canMutate: active && items.input.canMutate,
        renameBusy: refused || items.input.renameBusy,
      }}
      exportAvailable={availability}
      nested={nested}
    />
  );
}

/**
 * An artifact row's menu entries, rendered inside its menu: the menu content
 * mounts only while the menu is open or closing, so what the entries read is
 * read for that menu alone, not for every row in the tree. The serving
 * computer is asked only while the menu is open (`RowMenuOpenContext`):
 * whether the artifact can be shared and whether Rename still applies.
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

import { useMemo } from "react";
import { FileDown, Pencil, Trash2 } from "lucide-react";
import type { SidebarRowMenuEntry } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { useSidebarCopyIdMenuEntry } from "@/components/epic-canvas/sidebar/use-sidebar-copy-id-menu-entry";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useEpicExportArtifacts } from "@/hooks/epic/use-epic-export-artifacts-mutation";
import { useEpicStore } from "@/hooks/use-epic-store";
import { hasNestedMarkdownArtifacts } from "@/lib/artifacts/artifact-export-selection";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";

interface ArtifactRowMenuEntriesProps {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly canMutate: boolean;
  /** A rename is in flight: Rename waits for it. */
  readonly renameBusy: boolean;
  readonly onStartRename: () => void;
  readonly onPerformDelete: () => void;
}

export function useArtifactRowMenuEntries(
  props: ArtifactRowMenuEntriesProps,
): ReadonlyArray<SidebarRowMenuEntry> {
  const exportArtifacts = useEpicExportArtifacts();
  const markdown = useEpicStore((state) =>
    isMarkdownArtifactKind(state.artifacts.byId[props.nodeId]?.kind),
  );
  const nested = useEpicStore(
    (state) => markdown && hasNestedMarkdownArtifacts(state, props.nodeId),
  );
  const {
    canMutate,
    renameBusy,
    nodeId,
    nodeName,
    onPerformDelete,
    onStartRename,
  } = props;
  const copyIdEntry = useSidebarCopyIdMenuEntry(nodeId);
  const exportPending = exportArtifacts.isPending;
  const exportMutate = exportArtifacts.mutate;
  // Built once per input change rather than on every row render. This runs for
  // every row and allocates six entry objects plus their icons and closures;
  // it was ~74ms of self time in a burst profile back when a stamp re-rendered
  // all forty rows. Nothing downstream is memoized, so a stable array skips no
  // render on its own - this is purely the allocation, and it is why this
  // lands as hygiene rather than as part of the churn fix.
  return useMemo(() => {
    const exportOne = (format: "markdown" | "pdf"): void => {
      exportMutate({
        artifacts: [{ id: nodeId, title: nodeName }],
        format,
        archive: false,
        archiveTitle: null,
        includeNested: false,
      });
    };
    const exportNested = (format: "markdown" | "pdf"): void => {
      exportMutate({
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
    const entries: SidebarRowMenuEntry[] = [
      {
        kind: "item",
        id: "export-markdown",
        label: "Export as Markdown",
        icon: exportIcon,
        disabled: exportPending,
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
        disabled: exportPending,
        disabledTooltip: null,
        variant: "default",
        testIds: {
          dropdown: `epic-sidebar-export-pdf-${nodeId}`,
          context: `epic-sidebar-context-export-pdf-${nodeId}`,
        },
        onSelect: () => exportOne("pdf"),
      },
      ...(nested
        ? (["markdown", "pdf"] as const).map((format): SidebarRowMenuEntry => ({
            kind: "item",
            id: `export-nested-${format}`,
            label:
              format === "markdown"
                ? "Export with nested artifacts as Markdown ZIP"
                : "Export with nested artifacts as PDF ZIP",
            icon: exportIcon,
            disabled: exportPending,
            disabledTooltip: null,
            variant: "default",
            testIds: {
              dropdown: `epic-sidebar-export-nested-${format}-${nodeId}`,
              context: `epic-sidebar-context-export-nested-${format}-${nodeId}`,
            },
            onSelect: () => exportNested(format),
          }))
        : []),
      { kind: "separator", id: "after-export" },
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
    // Markdown/PDF exports require a Markdown body.
    return markdown
      ? entries
      : entries.filter(
          (entry) =>
            !["export-markdown", "export-pdf", "after-export"].includes(
              entry.id,
            ),
        );
  }, [
    markdown,
    nested,
    canMutate,
    copyIdEntry,
    exportMutate,
    exportPending,
    nodeId,
    nodeName,
    onPerformDelete,
    onStartRename,
    renameBusy,
  ]);
}

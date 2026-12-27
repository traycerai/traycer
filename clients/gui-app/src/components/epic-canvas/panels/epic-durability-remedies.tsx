import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useEpicRecoveryExportArtifacts } from "@/hooks/epic/use-epic-export-artifacts-mutation";
import {
  useEpicArtifactRecords,
  useEpicDurabilityPauseReason,
  useEpicDurabilityView,
  useEpicSnapshotMeta,
} from "@/lib/epic-selectors";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import { exportIsTheRemedy } from "@/lib/epic-export-remedy";
import { viewStatus } from "./epic-durability-plane";

/**
 * The paused-only remedies, the one part of the old durability badge that
 * stays an action (on the task's hover card and in its menu): an action a
 * person has to take is not a detail,
 * and a tooltip is not a place to click. Everything the badge used to SAY is
 * now a plane of the connection pill (`epic-durability-plane.ts`); this file
 * is only what a person can DO.
 *
 * Renders nothing for every status but `paused`, and nothing for the paused
 * reasons that have no remedy.
 */
export function EpicDurabilityRemedies() {
  // The status is decided BEFORE any provider-bound hook runs: the child
  // below reads the export mutation, which exists only under the app shell,
  // and every task's hover card renders this component. The old badge reached that
  // hook only on its paused arm, and so does this.
  if (!useExportIsTheRemedy()) return null;
  return <PausedRemedies />;
}

/**
 * {@link EpicDurabilityRemedies} as a row of a menu, offered on the same
 * terms. Choosing it keeps the menu open, so the row shows the export running.
 */
export function EpicDurabilityRemediesMenuItem() {
  if (!useExportIsTheRemedy()) return null;
  return <PausedRemediesMenuItem />;
}

function useExportIsTheRemedy(): boolean {
  const view = useEpicDurabilityView();
  const pauseReason = useEpicDurabilityPauseReason();
  return viewStatus(view) === "paused" && exportIsTheRemedy(pauseReason);
}

function PausedRemedies() {
  const exportAction = usePausedExport();
  return (
    <ExportArtifactsAction
      disabled={exportAction.disabled}
      pending={exportAction.pending}
      onExport={exportAction.onExport}
    />
  );
}

function PausedRemediesMenuItem() {
  const exportAction = usePausedExport();
  return (
    <DropdownMenuItem
      data-testid="epic-durability-export-menu-item"
      disabled={exportAction.disabled}
      onSelect={(event) => {
        event.preventDefault();
        exportAction.onExport();
      }}
    >
      <Download />
      Export artifacts
      {exportAction.pending ? <RemedyActionSpinner /> : null}
    </DropdownMenuItem>
  );
}

interface PausedExport {
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onExport: () => void;
}

function usePausedExport(): PausedExport {
  const exportArtifacts = useEpicRecoveryExportArtifacts();
  const records = useEpicArtifactRecords();
  const meta = useEpicSnapshotMeta();
  // Recovery document archives require Markdown bodies.
  const artifacts = records.flatMap((record) =>
    isMarkdownArtifactKind(record.type)
      ? [{ id: record.id, title: record.name }]
      : [],
  );
  return {
    disabled: artifacts.length === 0 || exportArtifacts.isPending,
    pending: exportArtifacts.isPending,
    onExport: () => {
      exportArtifacts.mutate({
        artifacts,
        format: "markdown",
        archive: true,
        archiveTitle: meta?.epicLight?.title ?? "Traycer",
        // Every artifact is already listed, and the archive lays them out as
        // the tree on its own.
        includeNested: false,
      });
    },
  };
}

/** Inline pending indicator, at the size the row's own type scale wants. */
function RemedyActionSpinner() {
  return (
    <AgentSpinningDots
      className="size-3"
      testId={undefined}
      variant={undefined}
    />
  );
}

function ExportArtifactsAction(props: {
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onExport: () => void;
}) {
  return (
    <Button
      type="button"
      size="inline-xs"
      variant="ghost"
      className="text-current underline underline-offset-2"
      data-testid="epic-durability-export"
      disabled={props.disabled}
      onClick={props.onExport}
    >
      Export artifacts
      {props.pending ? <RemedyActionSpinner /> : null}
    </Button>
  );
}

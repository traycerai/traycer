import { displayMoveRow } from "./connector-labels";
import type { EnvironmentMoveStopPreviewResponseV11 } from "@traycer/protocol/host/environment/move-contracts";
import type {
  StopManagedRow,
  StopNeedsChoiceRow,
} from "@/components/settings/move/stop-sharing-choices";
import { moveRowLabel } from "@/components/settings/personal/personal-page-status";

export function stopManagedFromPreview(
  preview: EnvironmentMoveStopPreviewResponseV11,
  logins: ReadonlyMap<string, string>,
): readonly StopManagedRow[] {
  return preview.managed.map((row) => previewRow(row, logins));
}

function previewRow(
  row: EnvironmentMoveStopPreviewResponseV11["managed"][number],
  logins: ReadonlyMap<string, string>,
): StopManagedRow {
  const shown = displayMoveRow(row, logins);
  return {
    kind: row.kind,
    key: row.key,
    label: moveRowLabel(shown),
    detail: shown.detail,
  };
}

export function stopNeedsChoiceFromPreview(
  preview: EnvironmentMoveStopPreviewResponseV11,
  logins: ReadonlyMap<string, string>,
): readonly StopNeedsChoiceRow[] {
  return preview.needsChoice.map((entry) => ({
    ...previewRow(entry.row, logins),
    origin: entry.origin,
    usedBy: entry.usedBy.map((row) => previewRow(row, logins).label),
  }));
}

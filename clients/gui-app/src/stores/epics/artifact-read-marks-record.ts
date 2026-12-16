/**
 * The persisted record of the device's read marks per task, and the two
 * named changes to it. Pure, so the window's store and the main process's
 * applier run the same rule on their own copies.
 *
 * The rules themselves (the watermark only rises within a history, a mark
 * records only above the watermark and the artifact's own mark, the budget
 * evicts the lowest activity) live in
 * `@traycer-clients/shared/epic-lanes/epic-index-read-marks`, which the
 * serving side applies too.
 */
import { epicIndexActivitySchema } from "@traycer/protocol/host/epic/index-subscribe";
import type { DevicePreferenceOperation } from "@traycer-clients/shared/device-preference-operations";
import {
  issueEpicIndexWatermark,
  recordEpicIndexReadMark,
  type EpicIndexDeviceReadMarks,
} from "@traycer-clients/shared/epic-lanes/epic-index-read-marks";

export type ArtifactReadMarksByEpic = Readonly<
  Record<string, EpicIndexDeviceReadMarks>
>;

function isActivity(value: unknown): value is string {
  return epicIndexActivitySchema.safeParse(value).success;
}

function isPlainRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * One task's marks as persisted, or `null` when the value is not that shape.
 * Records are rebuilt as own properties, so any id, `__proto__` included,
 * keeps its entry.
 */
function parseDeviceReadMarks(value: unknown): EpicIndexDeviceReadMarks | null {
  if (!isPlainRecord(value)) return null;
  const { history, watermark, marks } = value;
  if (typeof history !== "string" || history.length === 0) return null;
  if (!isActivity(watermark) || !isPlainRecord(marks)) return null;
  return {
    history,
    watermark,
    marks: Object.fromEntries(
      Object.entries(marks).flatMap(
        ([artifactId, activity]): [string, string][] =>
          isActivity(activity) ? [[artifactId, activity]] : [],
      ),
    ),
  };
}

/** Every task's marks as persisted; entries of another shape are dropped. */
export function parseReadMarksByEpic(value: unknown): ArtifactReadMarksByEpic {
  if (!isPlainRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(
      ([epicId, entry]): [string, EpicIndexDeviceReadMarks][] => {
        const marks = parseDeviceReadMarks(entry);
        return marks === null ? [] : [[epicId, marks]];
      },
    ),
  );
}

function marksOf(
  byEpic: ArtifactReadMarksByEpic,
  epicId: string,
): EpicIndexDeviceReadMarks | null {
  return Object.hasOwn(byEpic, epicId) ? byEpic[epicId] : null;
}

/** A named change to the device's read marks. */
export type ArtifactReadMarksChange = Extract<
  DevicePreferenceOperation,
  { readonly kind: "artifact-read-watermark" | "artifact-read-mark" }
>;

/** The marks after `change`, or `null` when it changes nothing. */
export function applyArtifactReadMarksChange(
  byEpic: ArtifactReadMarksByEpic,
  change: ArtifactReadMarksChange,
): ArtifactReadMarksByEpic | null {
  const held = marksOf(byEpic, change.epicId);
  const next =
    change.kind === "artifact-read-watermark"
      ? issueEpicIndexWatermark(held, change.history, change.watermark)
      : recordEpicIndexReadMark(
          held,
          change.history,
          change.artifactId,
          change.activity,
        );
  if (next === null) return null;
  if (
    held !== null &&
    next.history === held.history &&
    next.watermark === held.watermark &&
    JSON.stringify(next.marks) === JSON.stringify(held.marks)
  ) {
    return null;
  }
  return { ...byEpic, [change.epicId]: next };
}

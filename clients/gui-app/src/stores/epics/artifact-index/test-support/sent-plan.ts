import type { FakeEpicIndexLaneSession } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { EpicIndexPosition } from "@traycer/protocol/host/epic/index-subscribe";

function levelName(position: EpicIndexPosition): string {
  if (position.kind === "root") return "root";
  if (position.kind === "artifact") return `children of ${position.artifactId}`;
  const parent =
    position.parent.kind === "root" ? "root" : position.parent.artifactId;
  return `folder ${position.path} of ${parent}`;
}

/**
 * Every frame the client sent from the `from`th on, one line for each level or
 * artifact it names, sorted: what was asked for, however it was batched.
 */
export function sentPlanSince(
  session: FakeEpicIndexLaneSession,
  from: number,
): string[] {
  const levels = new Map<string, string>();
  const lines: string[] = [];
  for (const [index, frame] of session.sentFrames.entries()) {
    const named: string[] = [];
    switch (frame.kind) {
      case "watch":
        for (const level of frame.levels) {
          const name = levelName(level.key.position);
          levels.set(level.levelId, name);
          named.push(`watch ${name}`);
        }
        break;
      case "unwatch":
        for (const levelId of frame.levelIds)
          named.push(`unwatch ${levels.get(levelId) ?? levelId}`);
        break;
      case "pin":
        for (const pin of frame.pins) named.push(`pin ${pin.artifactId}`);
        break;
      case "unpin":
        for (const artifactId of frame.artifactIds)
          named.push(`unpin ${artifactId}`);
        break;
      default:
        named.push(frame.kind);
    }
    if (index >= from) lines.push(...named);
  }
  return lines.sort();
}

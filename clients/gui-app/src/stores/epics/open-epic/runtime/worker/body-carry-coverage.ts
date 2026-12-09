import type { OwedBodyWork } from "./owed-body-work";
import type {
  ArtifactBodyCarryManifest,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";

export type BodyCarryCapture = ArtifactBodyCarryManifest["bodies"][number];

function bodyCutKey(capture: BodyCarryCapture): string {
  return JSON.stringify(
    capture.cutId === undefined
      ? [capture.artifactId, capture.source.sourceDocGuid]
      : [capture.artifactId, "cut", capture.cutId],
  );
}

export function isUncoveredBodyCarry(
  work: OwedBodyWork | undefined,
  binding: WriteBinding,
  capture: BodyCarryCapture,
): boolean {
  return (
    work?.isOutstanding(
      binding,
      bodyCutKey(capture),
      capture.source.includedLocalSequence,
    ) ?? true
  );
}

export function markBodyCarryCovered(
  work: OwedBodyWork | undefined,
  binding: WriteBinding,
  capture: BodyCarryCapture,
): void {
  work?.settle(
    binding,
    bodyCutKey(capture),
    capture.source.includedLocalSequence,
  );
}

import type {
  ArtifactBodyCarryManifest,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";

export type BodyCarryCapture = ArtifactBodyCarryManifest["bodies"][number];

const settledBodyCuts = new WeakMap<object, Map<string, number>>();

function bodyCutKey(binding: WriteBinding, capture: BodyCarryCapture): string {
  return JSON.stringify(
    capture.cutId === undefined
      ? [binding, capture.artifactId, capture.source.sourceDocGuid]
      : [binding, capture.artifactId, "cut", capture.cutId],
  );
}

export function isUncoveredBodyCarry(
  source: object,
  binding: WriteBinding,
  capture: BodyCarryCapture,
): boolean {
  const last = settledBodyCuts.get(source)?.get(bodyCutKey(binding, capture));
  return last === undefined || last < capture.source.includedLocalSequence;
}

export function markBodyCarryCovered(
  source: object,
  binding: WriteBinding,
  capture: BodyCarryCapture,
): void {
  const previous = settledBodyCuts.get(source) ?? new Map<string, number>();
  const key = bodyCutKey(binding, capture);
  previous.set(
    key,
    Math.max(previous.get(key) ?? 0, capture.source.includedLocalSequence),
  );
  settledBodyCuts.set(source, previous);
}

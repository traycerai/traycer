/** The outgoing document and the successor document that replaces it. */
export interface BodySuccession {
  /** The outgoing session, told apart by identity. */
  readonly source: object;
  readonly artifactId: string;
  readonly sourceDocGuid: string;
  readonly successorDocGuid: string;
}

const provedBySource = new WeakMap<object, Set<string>>();

function successionKey({
  artifactId,
  sourceDocGuid,
  successorDocGuid,
}: BodySuccession): string {
  return JSON.stringify([artifactId, sourceDocGuid, successorDocGuid]);
}

/**
 * Records that the successor's document holds everything the source's server
 * confirmed. True of every later copy of that document too, and the source's
 * lane is gone, so its server confirms nothing more to this window. Kept
 * because a later copy cannot always show it: with no position the proof is
 * the same text, and the next word typed there ends that.
 */
export function noteProvedBodySource(succession: BodySuccession): void {
  const proved = provedBySource.get(succession.source) ?? new Set<string>();
  proved.add(successionKey(succession));
  provedBySource.set(succession.source, proved);
}

export function hasProvedBodySource(succession: BodySuccession): boolean {
  return (
    provedBySource.get(succession.source)?.has(successionKey(succession)) ===
    true
  );
}

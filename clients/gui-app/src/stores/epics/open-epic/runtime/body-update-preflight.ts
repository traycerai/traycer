import * as Y from "yjs";

type BodyStruct = Y.Item | Y.GC | Y.Skip;
type ReadClock = (client: number) => number;

function hasDependency(dependency: Y.ID | null, readClock: ReadClock): boolean {
  return dependency === null || readClock(dependency.client) > dependency.clock;
}

function canIntegrate(struct: BodyStruct, readClock: ReadClock): boolean {
  if (readClock(struct.id.client) < struct.id.clock) return false;
  if (!(struct instanceof Y.Item)) return true;
  return (
    hasDependency(struct.origin, readClock) &&
    hasDependency(struct.rightOrigin, readClock) &&
    hasDependency(
      struct.parent instanceof Y.ID ? struct.parent : null,
      readClock,
    )
  );
}

/**
 * Model Yjs's causal prerequisites before applying an all-or-nothing edit.
 * Read live clocks only for clients named in this update. A trial Y.Doc would
 * require encoding the whole body each time an editor sends a change.
 */
export function canApplyCompleteBodyUpdate(
  doc: Y.Doc,
  update: Uint8Array,
): boolean {
  if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null) {
    return false;
  }

  const { structs, ds } = Y.decodeUpdate(update);
  const advanced = new Map<number, number>();
  const readClock: ReadClock = (client) =>
    advanced.get(client) ?? Y.getState(doc.store, client);

  // A struct may depend on another client later in the encoded update.
  // Retry only the unresolved structs while the prospective clocks advance.
  let remaining = structs.filter((struct) => !(struct instanceof Y.Skip));
  while (remaining.length > 0) {
    const blocked = remaining.filter((struct) => {
      if (!canIntegrate(struct, readClock)) return true;
      const { client, clock } = struct.id;
      advanced.set(client, Math.max(readClock(client), clock + struct.length));
      return false;
    });
    if (blocked.length === remaining.length) return false;
    remaining = blocked;
  }

  for (const [client, deletions] of ds.clients) {
    const clock = readClock(client);
    if (deletions.some((deletion) => deletion.clock + deletion.len > clock)) {
      return false;
    }
  }
  return true;
}

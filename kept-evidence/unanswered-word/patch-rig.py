# patch-rig.py <rig> <out>: the rig can seed every document stream the app opens (as a server does), and tells what streams there were.
import sys
s=open(sys.argv[1]).read()
def r(a,b,n=1):
    global s
    assert s.count(a)==n,(s.count(a),a); s=s.replace(a,b)
r("export interface ProofScenarioOptions {","export interface ProofScenarioOptions {\n  readonly seedsEveryStream: boolean;")
r("      if (!record.seeded) {\n        record.seeded = true;","      if (!record.seeded || (options.seedsEveryStream && !seededLanes.has(lane))) {\n        record.seeded = true;\n        seededLanes.add(lane);")
r("  const records: ServerRecord[] = [];","  const records: ServerRecord[] = [];\n  const seededLanes = new WeakSet<ProofBodyLane>();")
r("  readonly artifactId: string;\n  /** The first server","  readonly artifactId: string;\n  trace(): string;\n  /** The first server")
r("""    shown: shownTexts,
    shownBy""","""    shown: shownTexts,
    trace: () => {
      followTile();
      const current = registry.peek(epicId);
      const state = current?.store.getState();
      return JSON.stringify({
        streams: spy.sessions.map((session, index) => `${hosts[index]?.hostId ?? "?"}:${session.bodyLanes.map((lane) => `${lane.closed ? "closed" : "open"}${seededLanes.has(lane) ? "+copy" : "-NOCOPY"}`).join(",")}`),
        shows: shownTexts(), by: tile.handle?.hostId ?? null, current: current?.hostId ?? null,
        held: registry.heldArtifactBody(epicId, artifactId)?.source.hostId ?? null,
        availability: state?.getArtifactBodyAvailability(artifactId) ?? null,
        unsynced: registry.hasUnsyncedEdits(epicId),
        received: records.map((record) => record.server.received().length),
      });
    },
    shownBy""")
# a server sends only the difference when the app says which document and how much of it it has
r("  const openSession = (): IStreamSession => {","  const openSession = (_method?: unknown, params?: () => unknown): IStreamSession => {\n    lastParams.read = params ?? (() => ({}));")
r("function scriptedStreams(","const lastParams: { read: () => unknown } = { read: () => ({}) };\nconst offers = new WeakMap<object, unknown>();\nconst offerOf = (value: unknown): { knownDocGuid: string; stateVectorBase64: string } | null => {\n  const offer: unknown = Reflect.get(Object(value), \"seedOffer\");\n  return offer === undefined || offer === null ? null : { knownDocGuid: String(Reflect.get(Object(offer), \"knownDocGuid\")), stateVectorBase64: String(Reflect.get(Object(offer), \"stateVectorBase64\")) };\n};\nfunction scriptedStreams(")
r("        session.bodyLanes.push(lane);","        offers.set(lane, lastParams.read);\n        session.bodyLanes.push(lane);")
r("              Y.encodeStateAsUpdate(doc),\n            ),\n          docUpdate","              sinceOf(lane, docGuid, doc),\n            ),\n          docUpdate")
r("/** A body of plain paragraphs, destroyed when the test ends. */",'''const seedKinds = new WeakMap<object, string>();
const sinceOf = (lane: object, docGuid: string, doc: Y.Doc): Uint8Array => {
  const read: unknown = offers.get(lane);
  const offer = typeof read === "function" ? offerOf(read()) : null;
  if (offer === null || offer.knownDocGuid !== docGuid) {
    seedKinds.set(lane, offer === null ? "whole" : "whole(other document offered)");
    return Y.encodeStateAsUpdate(doc);
  }
  seedKinds.set(lane, "difference");
  return Y.encodeStateAsUpdate(doc, Uint8Array.from(atob(offer.stateVectorBase64), (c) => c.charCodeAt(0)));
};

/** A body of plain paragraphs, destroyed when the test ends. */''')
s=s.replace('seededLanes.has(lane) ? "+copy"','seededLanes.has(lane) ? `+${seedKinds.get(lane) ?? "?"}`')
open(sys.argv[2],"w").write(s)
# the pool comes back on the same session with another document whose receipt names its old one
s=open(sys.argv[2]).read()
def q(a,b,n=1):
    global s
    assert s.count(a)==n,(s.count(a),a); s=s.replace(a,b)
q("    readonly seedCoverage: ArtifactSeedCoverage | undefined;\n    seeded: boolean;","    seedCoverage: ArtifactSeedCoverage | undefined;\n    seeded: boolean;")
q("  readonly seedPosition: number | undefined;\n}\n\n/** One server the window will meet","  readonly seedPosition: number | undefined;\n  readonly receiptOfOldDocument?: boolean;\n}\n\n/** One server the window will meet")
q("      record.doc = doc;\n      record.guid =","      if (restart.receiptOfOldDocument === true) record.seedCoverage = snapshotCoverage(record.guid, record.doc);\n      record.doc = doc;\n      record.guid =")
open(sys.argv[2],"w").write(s)
s=open(sys.argv[2]).read()
q("  trace(): string;","  trace(): string;\n  edit(change: (fragment: Y.XmlFragment) => void): void;")
q("    trace: () => {","    edit: (change) => {\n      followTile();\n      const fragment = tile.handle?.store.getState().getArtifactFragment(artifactId);\n      if (fragment === undefined || fragment === null) throw new Error(\"nothing shown\");\n      change(fragment);\n    },\n    trace: () => {")
open(sys.argv[2],"w").write(s)

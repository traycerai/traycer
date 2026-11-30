/**
 * How the terminal-agent record table merges the `epic.listTuiAgents` poll
 * (`applyTuiAgentRecords`), its only producer: a SERVED row is revision-guarded
 * (doc over doc excepted) and a registry row outranks a cloud replica
 * whatever their revisions.
 */
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type {
  TuiAgentRecordSummaryV11,
  TuiAgentRecordSummaryV13,
} from "@traycer/protocol/host/epic/tui-agent-records";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { useAuthStore } from "@/stores/auth/auth-store";
import { type EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  terminalAgentProjectionsEq,
  tuiAgentProjectionFromRecord,
} from "@/stores/epics/open-epic/projection-helpers";
import type { TuiAgentProjection } from "@/stores/epics/open-epic/types";

const USER = "user-a";

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: "epic-test",
      title: "Epic test",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

/**
 * A local row (registry- or doc-resident). Every scenario in this file is
 * about the MERGE (revision guards, omission fencing) rather than about doc
 * residency, so the default is `false` - an ordinary registry row.
 *
 * Built as the `@1.1` shape (both local arms are field-for-field identical
 * bar `origin`) and then given the `origin` its own `docResident` implies,
 * exactly as `epicListTuiAgentsUpgradeV11ToV12` derives it - so this factory
 * can never produce the one combination the wire itself cannot
 * (`docResident: true` paired with `origin: "registry"`, or the reverse).
 * Only the two local arms: this file never exercises a `cloud` row.
 */
function row(
  overrides: Partial<TuiAgentRecordSummaryV11>,
): Extract<TuiAgentRecordSummaryV13, { origin: "registry" | "doc" }> {
  const base: TuiAgentRecordSummaryV11 = {
    tuiAgentId: "tui-1",
    ownerUserId: USER,
    hostId: "host-A",
    harnessId: "claude",
    harnessSessionId: null,
    parentId: null,
    title: "An agent",
    isTitleEditedByUser: false,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    workspaceFolders: [],
    workspaceMode: null,
    model: null,
    reasoningEffort: null,
    agentMode: "regular",
    profileId: null,
    terminalAgentArgs: null,
    terminalShellCommand: null,
    terminalShellArgs: null,
    revision: 1,
    docResident: false,
    ...overrides,
  };
  // `@1.3`'s session facet, which the `@1.1` base this is built from has no
  // field for. `null` - "this host cannot say" - because every case here is
  // about the MERGE; a case about the facet stamps it onto the result.
  const wire = { ...base, sessionState: null, lastExit: null };
  return base.docResident
    ? { ...wire, origin: "doc" as const }
    : { ...wire, origin: "registry" as const };
}

/**
 * Every handle a test opens. A store subscribes to the auth store at
 * construction and unsubscribes only in `dispose()`, so an undisposed handle
 * would keep re-publishing and re-projecting on every later test's sign-out.
 */
const openHandles: OpenedStoreForTest[] = [];

function newSession(): OpenedStoreForTest {
  const captured: { value: EpicStreamCallbacks | null } = { value: null };
  const factory: EpicStreamClientFactory = (_id, callbacks) => {
    captured.value = callbacks;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    };
  };
  const handle = openStoreForTest({
    epicId: "epic-test",
    userId: null,
    // The factories go to the COMPOSITION now, not the store:
    // `createOpenEpicStore` stopped constructing a runtime, so a
    // suite that used to hand it a `streamClientFactory` has nothing
    // to hand it. `handle.doc` still resolves because this harness
    // builds the runtime in THIS thread.
    factories: {
      streamClientFactory: factory,
      laneSelection: null,
    },
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  if (captured.value === null) throw new Error("factory not invoked");
  captured.value.onSnapshot(makeMeta(), Y.encodeStateAsUpdate(new Y.Doc()));
  openHandles.push(handle);
  return handle;
}

/**
 * A session whose ROOT SNAPSHOT already carries doc content, for the tests that
 * need `docTuiAgents` to be non-empty before any record answers.
 *
 * Separate from {@link newSession} rather than a parameter on it: every other
 * test in this file asserts about the record TABLE and wants an empty doc, and
 * threading a seeder through them all would put a doc-projection concern into
 * eleven tests that have none.
 */
function newSessionSeeded(seedDoc: (doc: Y.Doc) => void): OpenedStoreForTest {
  const captured: { value: EpicStreamCallbacks | null } = { value: null };
  const factory: EpicStreamClientFactory = (_id, callbacks) => {
    captured.value = callbacks;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    };
  };
  const handle = openStoreForTest({
    epicId: "epic-test",
    userId: null,
    factories: {
      streamClientFactory: factory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  if (captured.value === null) throw new Error("factory not invoked");
  const seed = new Y.Doc();
  seedDoc(seed);
  captured.value.onSnapshot(makeMeta(), Y.encodeStateAsUpdate(seed));
  openHandles.push(handle);
  return handle;
}

/**
 * One doc-resident terminal agent, with every field
 * `projectTerminalAgent` requires.
 *
 * `harnessId: "codex"` because the projection DROPS a row whose harness this
 * build cannot dispatch (`narrowTuiHarnessId`) - a fixture naming `cursor` or
 * an unknown vendor would produce an empty slice and the alias pins would then
 * be asserting `EMPTY === EMPTY`, which holds for the wrong reason.
 */
function seedDocTerminalAgent(doc: Y.Doc, id: string, title: string): void {
  const agent = new Y.Map<unknown>();
  agent.set("id", id);
  agent.set("harnessId", "codex");
  agent.set("title", title);
  agent.set("parentId", null);
  agent.set("createdAt", 1);
  agent.set("updatedAt", 1);
  agent.set("hostId", "host-1");
  agent.set("workspaceFolders", ["/repo"]);
  agent.set("model", null);
  agent.set("reasoningEffort", null);
  agent.set("agentMode", "regular");
  agent.set("harnessSessionId", null);
  agent.set("terminalShellCommand", null);
  agent.set("terminalShellArgs", null);
  const agents = new Y.Map<unknown>();
  agents.set(id, agent);
  doc.getMap("epic").set("tuiAgents", agents);
}

function signedInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

// The auth store is module-global; do not leak this identity into the next test.
afterEach(() => {
  // Before the sign-out: a live handle's auth subscription would otherwise
  // re-publish and re-project a store the test is done with.
  for (const handle of openHandles.splice(0)) handle.dispose();
  useAuthStore.getState().setSignedOut();
});

describe("applyTuiAgentRecords merges rather than replaces", () => {
  it("still lets a served row advance the table when its revision is newer", () => {
    // The positive control for the guard above: same shape, newer revision, so
    // the poll must win. Without this a guard inverted to `>=` would pass the
    // test above and silently freeze the table against its own poll.
    signedInAs(USER);
    const handle = newSession();
    handle.store
      .getState()
      .applyTuiAgentRecords(
        [row({ tuiAgentId: "tui-1", title: "Before" })],
        null,
      );
    handle.store
      .getState()
      .applyTuiAgentRecords(
        [row({ tuiAgentId: "tui-1", title: "After", revision: 2 })],
        null,
      );

    expect(handle.store.getState().tuiAgentRecords.byId["tui-1"].title).toBe(
      "After",
    );
  });

  it("refreshes a doc-resident row on a later answer at the same revision: 0", () => {
    // H1: `tuiAgentRecordSummaryOfDocEntry` hardcodes every doc-resident row to
    // `revision: 0` on EVERY answer, because a doc entry has no registry seq
    // to report. The ordinary revision guard ("apply only when strictly
    // greater") would then reject every refresh of a doc-resident row against
    // itself - `0 <= 0` - freezing it at whatever the session's first answer
    // said, for the life of the session (H1). The two
    // titles below are the only way to observe the freeze: an unfixed guard
    // keeps "First poll" forever.
    //
    // Ablation: drop the `bothDocResident` waiver back to a bare
    // `row.revision <= held.revision` and this fails - the second answer's
    // title never lands.
    signedInAs(USER);
    const handle = newSession();
    const state = handle.store.getState();

    state.applyTuiAgentRecords(
      [
        row({
          tuiAgentId: "tui-1",
          docResident: true,
          revision: 0,
          title: "First poll",
        }),
      ],
      null,
    );
    expect(handle.store.getState().tuiAgentRecords.byId["tui-1"].title).toBe(
      "First poll",
    );

    state.applyTuiAgentRecords(
      [
        row({
          tuiAgentId: "tui-1",
          docResident: true,
          revision: 0,
          title: "Second poll",
        }),
      ],
      null,
    );
    expect(handle.store.getState().tuiAgentRecords.byId["tui-1"].title).toBe(
      "Second poll",
    );
  });

  it("still blocks a doc-resident row at revision 0 from clobbering a held registry row", () => {
    // The H1 waiver is narrow: it applies ONLY when both the held row and the
    // incoming row are doc-resident. A held REGISTRY row (revision >= 1) must
    // still win against a doc row at revision 0 - the ordinary guard, not the
    // waiver, governs this pair.
    signedInAs(USER);
    const handle = newSession();
    const state = handle.store.getState();

    state.applyTuiAgentRecords(
      [
        row({
          tuiAgentId: "tui-1",
          docResident: false,
          revision: 3,
          title: "Registry row",
        }),
      ],
      null,
    );

    state.applyTuiAgentRecords(
      [
        row({
          tuiAgentId: "tui-1",
          docResident: true,
          revision: 0,
          title: "Stale doc copy",
        }),
      ],
      null,
    );

    const held = handle.store.getState().tuiAgentRecords.byId["tui-1"];
    expect(held.title).toBe("Registry row");
    expect(held.docResident).toBe(false);
  });

  it("still lets adoption replace a held doc-resident row at revision 0 with a real registry row", () => {
    // The other direction the waiver must not break: the adoption path is a
    // registry row (revision >= 1) replacing a held DOC row at 0 - that must keep working,
    // since it is not a doc-over-doc comparison and the ordinary guard
    // (`0 <= n` is false) already lets it through.
    signedInAs(USER);
    const handle = newSession();
    const state = handle.store.getState();

    state.applyTuiAgentRecords(
      [
        row({
          tuiAgentId: "tui-1",
          docResident: true,
          revision: 0,
          title: "Frozen (doc-resident)",
        }),
      ],
      null,
    );

    state.applyTuiAgentRecords(
      [
        row({
          tuiAgentId: "tui-1",
          docResident: false,
          revision: 1,
          title: "Adopted (registry)",
        }),
      ],
      null,
    );

    const held = handle.store.getState().tuiAgentRecords.byId["tui-1"];
    expect(held.title).toBe("Adopted (registry)");
    expect(held.docResident).toBe(false);
  });
});

/**
 * The `tuiAgents` / `docTuiAgents` alias - the TWIN of the one
 * `chat-records-union.test.ts` pins, and the member of that pair that had no
 * pin at all until this suite grew one.
 *
 * There are exactly two producer aliases of this shape in the projection:
 * `unionChats` returns `docChats` itself when no record has answered, and
 * `unionTerminalAgents` returns `docAgents` on the same condition
 * (`projection-helpers.ts`). `chats === docChats` was pinned; `tuiAgents ===
 * docTuiAgents` was not, and it was severed identically and silently by the
 * store's per-key `replaceEqualDeep` pass - each key reconciled against its
 * own previous value, so two deep-equal results and no `===`.
 *
 * Pinned here rather than left to the chats twin's coverage because "the other
 * one is tested" is exactly the reasoning under which this one went unnoticed.
 */
describe("the doc slice is handed through by reference in doc-only mode", () => {
  it("aliases `tuiAgents` to `docTuiAgents` while no record has answered", () => {
    signedInAs(USER);
    const handle = newSessionSeeded((doc) => {
      seedDocTerminalAgent(doc, "doc-only", "Doc-only agent");
    });

    const state = handle.store.getState();
    expect(state.tuiAgents.allIds).toEqual(["doc-only"]);
    // The alias itself. A consumer reads `===` here as "no record layer".
    expect(state.tuiAgents).toBe(state.docTuiAgents);
  });

  it("un-aliases the moment a record answers, even when the content is unchanged", () => {
    // The other half, and the one that says the alias is a FACT about the
    // record layer rather than about content: the record below projects to a
    // row equal field-for-field to what the doc already held, and the slices
    // must still come apart.
    //
    // NOTE ON ITS HISTORY, so the vacuous era is on record: the sibling
    // assertion in `chat-records-union.test.ts` (`expect(chats).not.toBe(
    // docChats)`) passed for the whole period the alias was severed, because
    // nothing was ever aliased and a negative identity assertion cannot fail
    // in that world. It became a REAL pin only once aliasing was restored, and
    // so did this one. A `not.toBe` is only load-bearing beside a `toBe` that
    // holds.
    signedInAs(USER);
    const handle = newSessionSeeded((doc) => {
      seedDocTerminalAgent(doc, "both", "Same content");
    });
    const store = handle.store;
    expect(store.getState().tuiAgents).toBe(store.getState().docTuiAgents);

    store
      .getState()
      .applyTuiAgentRecords(
        [row({ tuiAgentId: "both", title: "Same content", revision: 1 })],
        null,
      );

    expect(store.getState().tuiAgents).not.toBe(store.getState().docTuiAgents);
    expect(store.getState().tuiAgents.byId.both.title).toBe("Same content");
  });
});

/** The narrow cross-host arm, as a delta or a snapshot row. */
function cloudRow(
  overrides: Partial<Extract<TuiAgentRecordSummaryV13, { origin: "cloud" }>>,
): TuiAgentRecordSummaryV13 {
  return {
    origin: "cloud",
    // See `row()`: the facet is `null` on a replica until the cloud metadata
    // projection carries it, which is the state `@1.3` documents for this arm.
    sessionState: null,
    lastExit: null,
    tuiAgentId: "tui-1",
    ownerUserId: USER,
    hostId: "host-elsewhere",
    harnessId: "claude",
    parentId: null,
    title: "An agent on my other machine",
    isTitleEditedByUser: false,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    revision: 1,
    ...overrides,
  };
}

describe("terminal-agent merge puts AUTHORITY before revision", () => {
  it("TRIPWIRE: a registry snapshot row replaces a held cloud row at a LOWER revision", () => {
    // THE STRANDING THIS PREVENTS. The host may legitimately answer with the
    // authoritative local row at or below a stale replica's revision - it
    // drops a replica sitting under a live local row SILENTLY, then serves the
    // local row from its next list. A revision-first rule rejects that as "not
    // newer" and keeps the cloud copy, which is unlaunchable and unforkable -
    // and because the id WAS in the snapshot, the omission fence cannot remove
    // it either. Nothing dislodges it until some later local mutation happens
    // to bump the revision.
    signedInAs(USER);
    const handle = newSession();
    handle.store
      .getState()
      .applyTuiAgentRecords([cloudRow({ revision: 999 })], null);
    handle.store
      .getState()
      .applyTuiAgentRecords([row({ tuiAgentId: "tui-1", revision: 1 })], null);

    expect(handle.store.getState().tuiAgentRecords.byId["tui-1"].origin).toBe(
      "registry",
    );
  });

  it("never lets a cloud row displace a local one, however new it is", () => {
    // The other direction, and the one that keeps a live local agent usable: a
    // replica arriving at a far higher revision must not turn an authoritative
    // row into an unlaunchable copy.
    signedInAs(USER);
    const handle = newSession();
    handle.store
      .getState()
      .applyTuiAgentRecords([row({ tuiAgentId: "tui-1", revision: 1 })], null);
    handle.store
      .getState()
      .applyTuiAgentRecords([cloudRow({ revision: 999 })], null);

    expect(handle.store.getState().tuiAgentRecords.byId["tui-1"].origin).toBe(
      "registry",
    );
  });

  it("still orders by revision BETWEEN two rows of the same authority", () => {
    // Authority is a tie-breaker between planes, not a licence to ignore
    // ordering. Two replicas still compare by revision, so a replayed or
    // reordered delta stays a no-op.
    signedInAs(USER);
    const handle = newSession();
    handle.store
      .getState()
      .applyTuiAgentRecords([cloudRow({ revision: 5, title: "newer" })], null);
    handle.store
      .getState()
      .applyTuiAgentRecords([cloudRow({ revision: 4, title: "older" })], null);

    expect(handle.store.getState().tuiAgentRecords.byId["tui-1"].title).toBe(
      "newer",
    );
  });
});

/**
 * `terminalAgentProjectionsEq` is the store's own CHANGE GATE - the projector
 * publishes a new slice only when a row's fields actually differ, so a field
 * missing from the comparison freezes it behind the gate forever, however
 * often the wire restates it. The facet is the sharpest case: a spawn or a
 * reap moves `sessionState`/`lastExit` and NOTHING else, so without these two
 * in the comparison the sidebar badge and the tile's asleep state would freeze
 * on the first answer of the session.
 */
describe("terminalAgentProjectionsEq treats the session facet as a change", () => {
  function projection(
    overrides: Partial<
      Pick<
        Extract<TuiAgentRecordSummaryV13, { origin: "registry" }>,
        "sessionState" | "lastExit"
      >
    >,
  ): TuiAgentProjection {
    const record = row({ tuiAgentId: "tui-1" });
    const projected = tuiAgentProjectionFromRecord({
      ...record,
      sessionState: null,
      lastExit: null,
      ...overrides,
    });
    if (projected === null) throw new Error("expected a projection");
    return projected;
  }

  it("returns false when only sessionState differs", () => {
    const a = projection({ sessionState: null });
    const b = projection({ sessionState: "sleeping" });
    expect(terminalAgentProjectionsEq(a, b)).toBe(false);
  });

  it("returns false when only lastExit differs", () => {
    const a = projection({ sessionState: "sleeping", lastExit: null });
    const b = projection({ sessionState: "sleeping", lastExit: "reaped" });
    expect(terminalAgentProjectionsEq(a, b)).toBe(false);
  });

  it("returns true when the facet is unchanged and nothing else differs", () => {
    const a = projection({ sessionState: "sleeping", lastExit: "reaped" });
    const b = projection({ sessionState: "sleeping", lastExit: "reaped" });
    expect(terminalAgentProjectionsEq(a, b)).toBe(true);
  });
});

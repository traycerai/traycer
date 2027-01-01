import { afterEach, describe, expect, it } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { silentLaneFactories } from "../test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

/**
 * CHARACTERIZATION - `hasUnsyncedEdits` and `getUnsyncedEdits` must answer the
 * same question the same way, in every state.
 *
 * Both readers must agree across live sessions and retained buffers so
 * quit-sheet protection and tab-close discard checks never diverge.
 *
 * Every arm asserts the CONCRETE expected answer as well as the agreement,
 * because agreement alone is satisfied by both sides saying "no" - which is
 * also what an empty registry says, and what a broken projection would say.
 */
function makeHandle(epicId: string, title: string) {
  const handle = openStoreForTest({
    epicId: epicId,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handle.store.setState((state) => ({ epic: { ...state.epic, title } }));
  return handle;
}

/**
 * The agreement assertion itself. Both readers are asked about the same epic
 * and must return the same verdict, and that verdict must be `expected` - so a
 * projection that always answered "no" fails here rather than passing on the
 * strength of both sides agreeing.
 */
function expectAgreement(epicId: string, expected: boolean): void {
  const registry = __getOpenEpicRegistryForTests();
  const viaRows = registry
    .getUnsyncedEdits()
    .some((row) => row.epicId === epicId);
  const viaPredicate = registry.hasUnsyncedEdits(epicId);
  expect({ viaRows, viaPredicate }).toEqual({
    viaRows: expected,
    viaPredicate: expected,
  });
}

describe("hasUnsyncedEdits agrees with getUnsyncedEdits", () => {
  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
  });

  it("an epic with nothing open has no unsynced work", () => {
    expectAgreement("epic-absent", false);
  });

  it("a clean live session has no unsynced work", () => {
    const registry = __getOpenEpicRegistryForTests();
    registry.acquireMounted("epic-clean", () =>
      makeHandle("epic-clean", "Clean"),
    );
    expectAgreement("epic-clean", false);
  });

  it("a dirty live session has unsynced work", () => {
    const registry = __getOpenEpicRegistryForTests();
    const handle = makeHandle("epic-dirty", "Dirty");
    registry.acquireMounted("epic-dirty", () => handle);
    handle.store.setState({ isDirty: true, unsyncedQueueSize: 2 });
    expectAgreement("epic-dirty", true);
  });

  it("a CLEAN live session beside a retained buffer has unsynced work", () => {
    // The F10 state: the re-point established a fresh, clean session and the
    // outgoing dirty handle was retained. Reading the live entry alone says
    // "clean" here, which is the drift this pins.
    const registry = __getOpenEpicRegistryForTests();
    const outgoing = makeHandle("epic-retained", "Retained");
    outgoing.store.setState({ isDirty: true, unsyncedQueueSize: 3 });
    registry.acquireMounted("epic-retained", () => outgoing);
    registry.replaceMounted(
      "epic-retained",
      outgoing,
      makeHandle("epic-retained", "Retained"),
      {
        hostStamp: "host-a",
        ownerIdentityKey: "key-a",
      },
    );
    expect(registry.retainedCountForTests("epic-retained")).toBe(1);
    expectAgreement("epic-retained", true);
  });

  it("a DIRTY live session beside a retained buffer has unsynced work", () => {
    // Mixed state (`live {absent, clean, dirty} x retained {0, >0}`): the live
    // half can drain over its transport while the retained buffer cannot.
    // A restart would discard the retained edits.
    const registry = __getOpenEpicRegistryForTests();
    const outgoing = makeHandle("epic-both", "Both");
    outgoing.store.setState({ isDirty: true, unsyncedQueueSize: 3 });
    registry.acquireMounted("epic-both", () => outgoing);
    const incoming = makeHandle("epic-both", "Both");
    registry.replaceMounted("epic-both", outgoing, incoming, {
      hostStamp: "host-a",
      ownerIdentityKey: "key-a",
    });
    incoming.store.setState({ isDirty: true, unsyncedQueueSize: 1 });

    // Premise, positively: BOTH halves are present. Either alone is a row
    // already covered above, so without this the arm could pass as a duplicate
    // of one of them.
    expect(registry.retainedCountForTests("epic-both")).toBe(1);
    expect(incoming.store.getState().isDirty).toBe(true);

    expectAgreement("epic-both", true);
  });

  it("a retained buffer whose LIVE ENTRY IS GONE still has unsynced work", () => {
    // With no live `entries` row, unsynced status must still come from the
    // retained map. A projection that walks only `entries` silently answers
    // "no" here - and "no" from a data-loss gate means the work is discarded
    // without asking.
    //
    // Reached through a real product path, not by poking internals:
    // `release(epicId, "keep", null)` is the ownership-denial arm, which drops the
    // live entry and deliberately preserves retained buffers.
    const registry = __getOpenEpicRegistryForTests();
    const outgoing = makeHandle("epic-orphaned", "Orphaned");
    outgoing.store.setState({ isDirty: true, unsyncedQueueSize: 4 });
    registry.acquireMounted("epic-orphaned", () => outgoing);
    registry.replaceMounted(
      "epic-orphaned",
      outgoing,
      makeHandle("epic-orphaned", "Orphaned"),
      {
        hostStamp: "host-a",
        ownerIdentityKey: "key-a",
      },
    );
    registry.release("epic-orphaned", "keep", null);

    // Premise, positively: the live entry really is gone and the retention
    // really did survive. Without this the arm below could pass for the wrong
    // reason - an epic with neither would also be "gone".
    expect(registry.peek("epic-orphaned")).toBeNull();
    expect(registry.retainedCountForTests("epic-orphaned")).toBe(1);

    expectAgreement("epic-orphaned", true);
  });
});

describe("getUnsyncedEdits memo key", () => {
  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
  });

  it("changes when ONLY `unsyncable` flips, so a re-point is not served a stale cached row", () => {
    // Retaining a dirty outgoing handle on re-point can leave `queueSize`,
    // `isDirty`, and `title` unchanged while `unsyncable` flips true; the memo
    // key must invalidate so update restarts still prompt before discarding.
    const registry = __getOpenEpicRegistryForTests();
    const outgoing = makeHandle("epic-memo", "Memo");
    outgoing.store.setState({ isDirty: true, unsyncedQueueSize: 3 });
    registry.acquireMounted("epic-memo", () => outgoing);

    const before = registry
      .getUnsyncedEdits()
      .find((row) => row.epicId === "epic-memo");
    expect(before).toBeDefined();
    // Premise: a dirty LIVE session (nothing retained yet) is not unsyncable.
    expect(before === undefined ? null : before.unsyncable).toBe(false);
    expect(before === undefined ? -1 : before.queueSize).toBe(3);
    expect(before === undefined ? false : before.isDirty).toBe(true);

    registry.replaceMounted(
      "epic-memo",
      outgoing,
      makeHandle("epic-memo", "Memo"),
      {
        hostStamp: "host-a",
        ownerIdentityKey: "key-a",
      },
    );
    // Premise: the re-point really did retain the outgoing handle.
    expect(registry.retainedCountForTests("epic-memo")).toBe(1);

    const after = registry
      .getUnsyncedEdits()
      .find((row) => row.epicId === "epic-memo");
    expect(after).toBeDefined();
    expect(after === undefined ? false : after.unsyncable).toBe(true);
    // The OTHER key parts are unchanged - this is what makes the arm
    // discriminating: a key that omits `unsyncable` would return `before`
    // unmodified instead of recomputing on this call.
    expect(after === undefined ? -1 : after.queueSize).toBe(3);
    expect(after === undefined ? false : after.isDirty).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import {
  applyDraftEntryOperation,
  withMissingDraftEntries,
  type DraftEntry,
  type DraftEntryOperation,
} from "../draft-entry-operations";
import { legacyImportRequestSchema } from "../legacy-import";
import type { PreferenceFieldRecord } from "../preference-field-edits";

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";
const FENCE = { hostId: "host-1", retract: false };

function composerRecord(state: PreferenceFieldRecord): PreferenceFieldRecord {
  return { version: 1, state };
}

/** What a record holds after each operation in turn, as main applies them. */
function applied(
  record: PreferenceFieldRecord,
  operations: readonly DraftEntryOperation[],
): PreferenceFieldRecord {
  return operations.reduce(
    (current, operation) =>
      applyDraftEntryOperation(current, operation) ?? current,
    record,
  );
}

const moveLegacyFence: DraftEntryOperation = {
  kind: "draft-fences-move",
  moves: [{ from: "legacy", to: "derived", fence: FENCE }],
};

describe("draft entries taken in from Local Storage", () => {
  it("puts a draft only where the record holds none", () => {
    const record = composerRecord({ drafts: { kept: "held" } });
    const entries: DraftEntry[] = [
      { path: ["drafts", "kept"], value: "older build" },
      { path: ["drafts", "new"], value: "older build" },
      { path: ["pendingSubmittedDraftDeletes", "sent"], value: FENCE },
    ];

    const once = withMissingDraftEntries(record, entries);

    expect(once).toEqual(
      composerRecord({
        drafts: { kept: "held", new: "older build" },
        pendingSubmittedDraftDeletes: { sent: FENCE },
      }),
    );
    expect(once && withMissingDraftEntries(once, entries)).toBeNull();
  });
});

describe("the draft entries a legacy import may name", () => {
  it("accepts only the shapes the named record's drafts have", () => {
    const accepts = (key: string, path: readonly string[]) =>
      legacyImportRequestSchema.safeParse({
        family: "drafts",
        scan: {
          kind: "complete",
          batch: {
            records: [{ key, record: {}, entries: [{ path, value: "draft" }] }],
          },
        },
      }).success;

    expect(accepts(COMPOSER_KEY, ["drafts", "epic:chat"])).toBe(true);
    expect(accepts(COMPOSER_KEY, ["canvasByWindow", "w1", "epic:chat"])).toBe(
      true,
    );
    // Another record's shape, and a field no draft is kept under.
    expect(
      accepts(COMPOSER_KEY, ["accounts", "a", "threadBoxes", "bot", "box"]),
    ).toBe(false);
    expect(accepts(COMPOSER_KEY, ["version"])).toBe(false);
    expect(
      accepts("traycer-gui-app:new-conversation-drafts", ["drafts", "epic"]),
    ).toBe(false);
  });
});

describe("submitted-draft fences moved to the host's id", () => {
  it("leaves a fence removed when another window's move arrives after the completion", () => {
    const record = composerRecord({
      pendingSubmittedDraftDeletes: { derived: FENCE },
    });
    const completed = composerRecord({ pendingSubmittedDraftDeletes: {} });

    expect(applyDraftEntryOperation(completed, moveLegacyFence)).toBeNull();
    // A move that arrives first, then the completion, ends the same way.
    const movedThenCompleted = applied(
      composerRecord({ pendingSubmittedDraftDeletes: { legacy: FENCE } }),
      [moveLegacyFence],
    );
    expect(movedThenCompleted).toEqual(record);
  });

  it("keeps the saved account when an older window moves an unscoped fence", () => {
    const scoped = { ...FENCE, accountId: "owner" };
    const moved = applied(
      composerRecord({ pendingSubmittedDraftDeletes: { legacy: scoped } }),
      [moveLegacyFence],
    );
    expect(moved).toEqual(
      composerRecord({ pendingSubmittedDraftDeletes: { derived: scoped } }),
    );
  });

  it("keeps a fence already at the new id", () => {
    const other = { hostId: "host-2", retract: true };

    expect(
      applied(
        composerRecord({
          pendingSubmittedDraftDeletes: { legacy: FENCE, derived: other },
        }),
        [moveLegacyFence],
      ),
    ).toEqual(
      composerRecord({ pendingSubmittedDraftDeletes: { derived: other } }),
    );
  });
});

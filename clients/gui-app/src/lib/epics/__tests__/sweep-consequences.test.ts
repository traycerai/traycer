import { describe, expect, it } from "vitest";
import {
  captureReviewSnapshot,
  consentCoversRow,
  distinctExternalEpicIds,
  finalSweepButtonLabel,
  isBulkScopeRow,
  mergeSessionOutcomes,
  reconcileSessionOutcomes,
  removeButtonLabel,
  selectAllCountCopy,
  selectionIsSafeOnly,
} from "@/lib/epics/sweep-consequences";
import type { EpicSweepWorktreeRow } from "@/hooks/epic/use-epic-sweep-worktree-candidates-query";

function row(
  over: Partial<EpicSweepWorktreeRow> & Pick<EpicSweepWorktreeRow, "note">,
): EpicSweepWorktreeRow {
  return {
    entry: {
      worktreePath: "/wt/a",
      branch: "feat",
      repoLabel: "acme/app",
      repoIdentifier: null,
      inUse: over.note === "in-use",
      uncommittedCount: 0,
      gitRemovable: true,
      scripts: null,
      owners: [],
      lastActivityAt: null,
      branchStatus: null,
      createdAt: null,
      prState: "merged",
      prNumber: null,
      prUrl: null,
      mergedHeadShaMatches: true,
      submodules: [],
      atBaseCommit: false,
      resolvedAt: 1,
    },
    tier: over.note === "in-use" ? "in-use" : "merged",
    defaultChecked: over.note === null,
    disabled: false,
    holders: [],
    holdersStatus: "none",
    ...over,
  };
}

describe("sweep consequence copy", () => {
  it("treats only proven exclusive idle rows as the one-click path", () => {
    expect(selectionIsSafeOnly([row({ note: null })])).toBe(true);
    expect(selectionIsSafeOnly([row({ note: "in-use" })])).toBe(false);
    expect(selectionIsSafeOnly([row({ note: "not-landed" })])).toBe(false);
    expect(selectionIsSafeOnly([row({ note: "shared" })])).toBe(false);
  });

  it("states the outcome on both buttons, never a category or a review", () => {
    // The consequences are explained in the body; the buttons say what
    // clicking them removes.
    expect(removeButtonLabel(1)).toBe("Remove 1 worktree");
    expect(removeButtonLabel(3)).toBe("Remove 3 worktrees");
    expect(finalSweepButtonLabel([row({ note: "in-use" })])).toBe(
      "Confirm and remove 1 worktree",
    );
    expect(
      finalSweepButtonLabel([
        row({ note: "in-use" }),
        row({ note: "not-landed" }),
        row({ note: "shared" }),
      ]),
    ).toBe("Confirm and remove 3 worktrees");
  });

  it("renders the select-all count without an in-use qualifier", () => {
    expect(selectAllCountCopy({ selected: 5, total: 7 })).toBe(
      "5 of 7 selected",
    );
    expect(isBulkScopeRow(row({ note: "in-use" }))).toBe(true);
    expect(isBulkScopeRow(row({ note: "in-use", disabled: true }))).toBe(false);
    expect(isBulkScopeRow(row({ note: "not-landed" }))).toBe(true);
    expect(isBulkScopeRow(row({ note: null }))).toBe(true);
  });

  it("counts distinct external Tasks, not bindings", () => {
    const sharedA = row({
      note: "shared",
      entry: {
        ...row({ note: "shared" }).entry,
        worktreePath: "/wt/a",
        owners: [
          {
            epicId: "epic-1",
            ownerKind: "chat",
            ownerId: "c1",
            updatedAt: 1,
          },
          {
            epicId: "epic-ext",
            ownerKind: "chat",
            ownerId: "c2",
            updatedAt: 1,
          },
        ],
      },
    });
    const sharedB = row({
      note: "shared",
      entry: {
        ...row({ note: "shared" }).entry,
        worktreePath: "/wt/b",
        owners: [
          {
            epicId: "epic-1",
            ownerKind: "chat",
            ownerId: "c1",
            updatedAt: 1,
          },
          {
            epicId: "epic-ext",
            ownerKind: "chat",
            ownerId: "c3",
            updatedAt: 1,
          },
        ],
      },
    });
    expect(
      distinctExternalEpicIds([sharedA, sharedB], new Set(["epic-1"])),
    ).toEqual(["epic-ext"]);
  });

  it("merges new uncertain/failed outcomes without dropping prior deferred paths", () => {
    const current = new Map([
      ["/wt/maybe", { kind: "uncertain" as const, identity: "feat-maybe" }],
    ]);
    const merged = mergeSessionOutcomes(
      current,
      {
        removed: [],
        uncertain: [],
        failed: ["/wt/fail"],
      },
      new Map([["/wt/fail", "feat-fail"]]),
    );
    expect(merged.get("/wt/maybe")?.kind).toBe("uncertain");
    expect(merged.get("/wt/fail")).toEqual({
      kind: "failed",
      identity: "feat-fail",
    });
  });

  it("re-enables still-listed uncertain paths after a proof refresh", () => {
    const current = new Map([
      ["/wt/maybe", { kind: "uncertain" as const, identity: "feat-maybe" }],
      ["/wt/fail", { kind: "failed" as const, identity: "feat-fail" }],
    ]);
    const reconciled = reconcileSessionOutcomes(current, [
      row({
        note: "in-use",
        entry: { ...row({ note: "in-use" }).entry, worktreePath: "/wt/maybe" },
      }),
      row({
        note: "in-use",
        entry: { ...row({ note: "in-use" }).entry, worktreePath: "/wt/fail" },
      }),
    ]);
    expect(reconciled.has("/wt/maybe")).toBe(false);
    expect(reconciled.get("/wt/fail")?.kind).toBe("failed");
  });
});

describe("consentCoversRow", () => {
  const selected = new Set(["epic-1"]);
  const unlanded = (uncommittedCount: number): EpicSweepWorktreeRow =>
    row({
      note: "not-landed",
      entry: { ...row({ note: null }).entry, uncommittedCount },
    });
  const sharedWith = (...epicIds: readonly string[]): EpicSweepWorktreeRow =>
    row({
      note: "shared",
      entry: {
        ...row({ note: null }).entry,
        owners: epicIds.map((epicId) => ({
          epicId,
          ownerKind: "chat" as const,
          ownerId: `chat-${epicId}`,
          updatedAt: 1,
        })),
      },
    });

  const openPr = (ahead: number | null): EpicSweepWorktreeRow =>
    row({
      note: "not-landed",
      entry: {
        ...row({ note: null }).entry,
        prState: "open",
        branchStatus: { ahead, behind: 0, mergedIntoDefault: false },
      },
    });
  const onBranch = (
    over: EpicSweepWorktreeRow,
    branch: string,
  ): EpicSweepWorktreeRow => ({ ...over, entry: { ...over.entry, branch } });
  const inUse = (fresh: EpicSweepWorktreeRow): EpicSweepWorktreeRow =>
    row({ note: "in-use", entry: { ...fresh.entry, inUse: true } });

  it("shows the loss and the other Tasks behind an in-use worktree", () => {
    const lossy = inUse(unlanded(1));
    const shared = inUse(sharedWith("epic-1", "epic-2"));

    const snapshot = captureReviewSnapshot(
      [lossy, shared],
      selected,
      undefined,
    );

    expect(snapshot.unproven).toEqual([lossy]);
    expect(snapshot.shared).toEqual([shared]);
    expect(snapshot.inUse).toEqual([lossy, shared]);
  });

  it.each([
    ["in use, now safe", row({ note: "in-use" }), row({ note: null }), true],
    ["still in use", row({ note: "in-use" }), row({ note: "in-use" }), true],
    ["safe, now in use", row({ note: null }), row({ note: "in-use" }), false],
    ["in use, now unlanded", row({ note: "in-use" }), unlanded(1), false],
    [
      "in use, gained unlanded work",
      inUse(row({ note: null })),
      inUse(unlanded(1)),
      false,
    ],
    [
      "in use, more unlanded work",
      inUse(unlanded(1)),
      inUse(unlanded(2)),
      true,
    ],
    [
      "in use, gained a Task",
      inUse(sharedWith("epic-1")),
      inUse(sharedWith("epic-1", "epic-2")),
      false,
    ],
    [
      "shared, gained unlanded work",
      sharedWith("epic-1", "epic-2"),
      row({
        note: "shared",
        entry: { ...sharedWith("epic-1", "epic-2").entry, uncommittedCount: 1 },
      }),
      false,
    ],
    ["more commits on an open PR", openPr(1), openPr(3), false],
    ["fewer commits on an open PR", openPr(3), openPr(1), true],
    ["an open PR's commits no longer known", openPr(3), openPr(null), false],
    [
      "unlanded work on another branch",
      unlanded(1),
      onBranch(unlanded(1), "other"),
      false,
    ],
    [
      "in use, unlanded work on another branch",
      inUse(unlanded(1)),
      inUse(onBranch(unlanded(1), "other")),
      false,
    ],
    ["the same unlanded work", unlanded(1), unlanded(1), true],
    ["more unlanded work", unlanded(1), unlanded(2), false],
    [
      "one of the shown Tasks",
      sharedWith("epic-1", "epic-2", "epic-3"),
      sharedWith("epic-1", "epic-2"),
      true,
    ],
    [
      "a Task that was not shown",
      sharedWith("epic-1", "epic-2"),
      sharedWith("epic-1", "epic-3"),
      false,
    ],
  ])("%s", (_name, consented, fresh, covered) => {
    expect(consentCoversRow(consented, fresh, selected)).toBe(covered);
  });
});

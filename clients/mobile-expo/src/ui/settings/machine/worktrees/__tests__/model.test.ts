import { expect, it } from "vitest";
import { consentFor, consentForAll, droppedMessage } from "../consent";
import {
  canSelect,
  checkingReason,
  groupByRepository,
  isChecking,
  narrow,
  noOverlay,
  nothingShown,
  rowOf,
  selectsWithAll,
  type Narrowing,
} from "../model";
import { checked, entry, unknown } from "./entry";

const DAY = 86_400_000;
const everything: Narrowing = { search: "", tiers: [], inactiveDays: null };
const noTitles: ReadonlyMap<string, string> = new Map();
const paths = (rows: readonly { readonly path: string }[]) =>
  rows.map((row) => row.path);

it("clears a delete only on facts at least as new as the listing", () => {
  const base = entry("a", { resolvedAt: 2_000 });
  const overlay = { errored: false, remembered: false };
  const older = rowOf(base, {
    ...overlay,
    entry: entry("a", { resolvedAt: 1_000, uncommittedCount: 9 }),
  });
  expect(older).toMatchObject({ check: "ready", clearance: "pending" });
  expect(older.entry).toBe(base);

  const newer = entry("a", { resolvedAt: 3_000 });
  expect(rowOf(base, { ...overlay, entry: newer })).toMatchObject({
    entry: newer,
    clearance: "ready",
  });
});

it("shows a remembered state without clearing a delete on it", () => {
  const base = entry("a", {});
  const row = rowOf(base, { entry: base, errored: false, remembered: true });
  expect(row).toMatchObject({ check: "ready", clearance: "pending" });
  expect(isChecking(row)).toBe(true);
});

it("ignores the state of another worktree made at the same path", () => {
  const row = rowOf(entry("a", { createdAt: 5_000 }), {
    entry: entry("a", { createdAt: 1_000 }),
    errored: false,
    remembered: true,
  });
  expect(row).toMatchObject({ known: null, tier: null, check: "pending" });
});

it("groups by repository in listed order and puts undated rows last", () => {
  const rows = [
    checked("undated", { createdAt: null }),
    checked("old", { createdAt: 1 }),
    checked("other", { repoLabel: "sample/web", repoIdentifier: null }),
    checked("new", { createdAt: 2 }),
  ];
  const shown = (sort: "newest" | "oldest") =>
    groupByRepository(rows, sort).map((group) => paths(group.rows));
  expect(shown("newest")).toEqual([["new", "old", "undated"], ["other"]]);
  expect(shown("oldest")).toEqual([["old", "new", "undated"], ["other"]]);
});

it("finds rows by task title, branch and pull request number", () => {
  const rows = [
    checked("a", {
      owners: [{ epicId: "t1", ownerKind: "chat", ownerId: "c", updatedAt: 0 }],
    }),
    checked("b", { branch: "fix/Keyboard" }),
    checked("c", { prNumber: 512 }),
  ];
  const titles = new Map([["t1", "Pay invoices"]]);
  const find = (search: string) =>
    paths(narrow(rows, titles, { ...everything, search }, 0));
  expect(find("  INVOICES ")).toEqual(["a"]);
  expect(find("keyboard")).toEqual(["b"]);
  expect(find("#512")).toEqual(["c"]);
});

it("keeps rows of unknown state out of a filtered list", () => {
  const now = 100 * DAY;
  const rows = [
    checked("idle", { lastActivityAt: now - 40 * DAY }),
    checked("recent", { lastActivityAt: now - DAY }),
    checked("never", { lastActivityAt: null }),
    rowOf(entry("checking", { lastActivityAt: 0 }), noOverlay),
  ];
  const narrowing: Narrowing = { ...everything, inactiveDays: 30 };
  expect(paths(narrow(rows, noTitles, narrowing, now))).toEqual(["idle"]);
  expect(paths(narrow(rows, noTitles, everything, now))).toHaveLength(4);
  expect(nothingShown([], noTitles, narrowing)).toBe(
    "No worktrees have been inactive for 30 days.",
  );
});

it("selects neither unverified nor deleting rows, and leaves used ones to pick by hand", () => {
  const none: ReadonlySet<string> = new Set();
  const used = checked("used", { inUse: true });
  expect(canSelect(used, none)).toBe(true);
  expect(selectsWithAll(used, none)).toBe(false);
  expect(canSelect(used, new Set(["used"]))).toBe(false);

  const unverified = entry("a", { resolvedAt: null });
  expect(canSelect(rowOf(unverified, noOverlay), none)).toBe(false);
  expect(canSelect(unknown("a", { resolvedAt: null }), none)).toBe(true);
  expect(checkingReason([rowOf(unverified, noOverlay), used])).toBe(
    "1 selected worktree is still checking status",
  );
});

it("says what deleting one worktree loses", () => {
  const ahead = (count: number | null) => ({
    branchStatus: { ahead: count, behind: 0, mergedIntoDefault: false },
  });
  expect(consentFor(checked("a", { uncommittedCount: 2 }))).toMatchObject({
    title: "Discard 2 uncommitted changes?",
    action: "Delete and discard",
  });
  expect(consentFor(unknown("a", { uncommittedCount: 1 })).message).toContain(
    "could not be verified",
  );
  expect(consentFor(unknown("a", {})).action).toBe("Delete anyway");
  expect(consentFor(checked("a", { gitUnreadable: true })).action).toBe(
    "Delete anyway",
  );
  expect(consentFor(checked("a", ahead(null))).title).toBe(
    "Delete worktree with unpushed local commits?",
  );
  expect(consentFor(checked("a", ahead(1))).title).toBe(
    "Delete worktree with 1 unpushed commit?",
  );
  expect(consentFor(checked("a", ahead(0))).title).toBe("Delete worktree?");
});

it("says what deleting several loses and what stays", () => {
  const dirty = checked("dirty", { uncommittedCount: 3 });
  const lost = unknown("lost", { branchStatus: null });
  const used = checked("used", { inUse: true });
  const consent = consentForAll([dirty, lost], [dirty, lost, used]);
  expect(consent).toMatchObject({
    title: "Delete 2 worktrees?",
    action: "Delete and discard",
    left: "1 not selected: 1 in use",
    paths: ["dirty", "lost"],
  });
  expect(consent.warnings).toEqual([
    "Uncommitted changes in 1 worktree (3 changes) will be permanently lost.",
    expect.stringContaining("Activity status for 1 worktree"),
  ]);
  expect(droppedMessage([used])).toBe(
    "1 worktree became ineligible and was skipped: 1 in use.",
  );
});

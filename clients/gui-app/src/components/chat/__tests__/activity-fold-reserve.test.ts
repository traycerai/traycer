import { describe, it, expect } from "vitest";
import { ActivityReserve, type FoldExit } from "../activity-fold-reserve";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import { assistantModel, userModel } from "./chat-turn-minimap-test-fixtures";

function command(id: string): TranscriptListRow {
  return {
    key: id + "#segment:1",
    kind: "hydrated",
    ordinal: 0,
    part: null,
    model: {
      ...assistantModel(id, ""),
      segments: [{ id, kind: "text", markdown: id, isStreaming: false }],
    },
  };
}

function message(after: string): TranscriptListRow {
  return {
    key: after + "-steer",
    kind: "hydrated",
    ordinal: 1,
    part: null,
    model: {
      ...userModel(after + "-steer", "Please continue"),
      steeredAfterRowId: after,
    },
  };
}

function fixture() {
  const rows = [command("a"), message("a")];
  const known = new Map([
    [rows[0].key, 124],
    [rows[1].key, 58],
  ]);
  const first = group("a");
  const budget = new ActivityReserve(first.exit, rows[1].key, true, {
    prior: 0,
    previous: undefined,
  });
  function group(id: string) {
    const grid = document.createElement("div");
    let height = 64;
    Object.defineProperty(grid, "offsetHeight", { get: () => height });
    const exit: FoldExit = {
      row: command(id).key,
      grid,
      group: "activity:" + id,
      open: 64,
    };
    return {
      exit,
      close: (pixels: number) => {
        height = 64 - pixels;
        known.set(exit.row, 124 - pixels);
      },
    };
  }
  function measure(estimate: number, current: ActivityReserve) {
    return current.measure(
      rows,
      new Map(rows.map((r, i) => [r.key, i])),
      (key) => known.get(key),
      () => estimate,
    );
  }
  return { rows, known, first, budget, measure, group };
}

describe("the measured space after a steer", () => {
  it.each([true, false])(
    "discounts a measured placeholder before clearing detached space with original keys %s",
    (keep) => {
      const { rows, known, first, budget, measure } = fixture();
      measure(120, budget);
      first.close(64);
      rows.push(command("b"));
      known.set(rows[2].key, 40);
      expect(measure(120, budget)).toBe(24);
      const tail = command("replacement");
      rows[2] = {
        kind: "placeholder",
        key: tail.key,
        ordinal: 2,
        entry: null,
        provenance: "index",
      };
      if (!keep) rows.splice(0, 2);
      known.set(tail.key, 120);
      expect(measure(120, budget)).toBe(24);
      expect(budget.lost).toBe(true);
      expect(budget.provisional).toBe(120);
      expect(1080 - budget.remaining - budget.provisional).toBe(936);
      rows[rows.length - 1] = tail;
      known.set(tail.key, 30);
      expect(measure(120, budget)).toBe(24);
      expect(budget.provisional).toBe(0);
      expect(990 - budget.remaining).toBe(966);
    },
  );

  it("discounts only trailing estimates for follow and every provisional row for clearance", () => {
    const { rows, known, budget } = fixture();
    rows.push(command("b"), command("c"), command("d"));
    const read = () =>
      budget.measure(
        rows,
        new Map(rows.map((r, i) => [r.key, i])),
        (key) => known.get(key),
        (key) => (key === rows[4].key ? 75 : 120),
      );
    read();
    expect(budget.unmeasuredSuffix).toBe(315);
    known.set(rows[3].key, 32);
    read();
    expect(budget.spent).toBe(32);
    expect(budget.unmeasuredSuffix).toBe(75);
    expect(budget.provisional).toBe(195);
    known.set(rows[4].key, 75);
    read();
    expect(budget.unmeasuredSuffix).toBe(0);
    expect(budget.provisional).toBe(120);
  });

  it("keeps history out of clearance when a replacement removes both original keys", () => {
    const { rows, first, budget, measure } = fixture();
    const history: TranscriptListRow[] = Array.from(
      { length: 1000 },
      (_, ordinal) => ({
        kind: "placeholder",
        key: "history-" + String(ordinal),
        ordinal,
        entry: null,
        provenance: "index",
      }),
    );
    rows.unshift(...history);
    measure(120, budget);
    first.close(64);
    expect(measure(120, budget)).toBe(64);
    const shell: TranscriptListRow = {
      kind: "placeholder",
      key: "new",
      ordinal: 1000,
      entry: null,
      provenance: "index",
    };
    rows.splice(history.length, 2, shell);
    rows.shift();
    const estimates: string[] = [];
    budget.measure(
      rows,
      new Map(rows.map((row, i) => [row.key, i])),
      () => undefined,
      (key) => {
        estimates.push(key);
        return 120;
      },
    );
    expect(estimates).toEqual(["new"]);
    expect(budget.provisional).toBe(120);
    expect(budget.remaining).toBe(64);
  });

  it.each([40, 120])(
    "charges the first 40 px measurement once after an estimate of %i",
    (estimate) => {
      const { rows, known, first, budget, measure } = fixture();
      measure(120, budget);
      first.close(64);
      rows.push(command("b"));
      expect(measure(estimate, budget)).toBe(64);
      expect(budget.provisional).toBe(estimate);
      known.set(rows[2].key, 40);
      expect(measure(estimate, budget)).toBe(24);
      expect(budget.provisional).toBe(0);
      expect(measure(120, budget)).toBe(24);
      known.set(rows[1].key, 68);
      expect(measure(120, budget)).toBe(14);
    },
  );
  it("charges a hydrated placeholder on its first equal-size measurement", () => {
    const { rows, known, first, budget, measure } = fixture();
    measure(40, budget);
    first.close(64);
    const tail = command("b");
    rows.push({
      kind: "placeholder",
      key: tail.key,
      ordinal: 2,
      entry: null,
      provenance: "index",
    });
    expect(measure(40, budget)).toBe(64);
    rows[2] = tail;
    expect(measure(40, budget)).toBe(64);
    expect(budget.provisional).toBe(40);
    known.set(tail.key, 40);
    expect(measure(40, budget)).toBe(24);
    expect(budget.provisional).toBe(0);
    expect(measure(40, budget)).toBe(24);
  });

  it("charges a same-commit command that has a key but no measurement", () => {
    const { rows, known, first, measure } = fixture();
    rows.push(command("b"));
    const paid = new Map(rows.map((row, i) => [row.key, i]));
    const budget = new ActivityReserve(
      { ...first.exit, paid },
      rows[1].key,
      false,
      { prior: 0, previous: undefined },
    );
    measure(120, budget);
    expect(budget.provisional).toBe(120);
    known.set(rows[2].key, 120);
    first.close(64);
    expect(measure(120, budget)).toBe(0);
    expect(budget.spent).toBe(120);
  });

  it("separates a paid indicator from output measured after the first pass", () => {
    const { rows, known, first, budget, measure } = fixture();
    rows.push({
      key: "trailer",
      ordinal: 2,
      kind: "hydrated",
      model: assistantModel("trailer", ""),
      part: null,
    });
    known.set("trailer", 52);
    measure(120, budget);
    expect(budget.spent).toBe(0);
    known.set("trailer", 128);
    measure(120, budget);
    expect(budget.spent).toBe(76);
    first.close(64);
    expect(measure(120, budget)).toBe(0);
  });
  it("does not pay a pending tool as arrival, or charge net-zero and prefix changes", () => {
    const { rows, known, first, budget, measure } = fixture();
    rows.push(command("b"));
    measure(120, budget);
    expect(budget.provisional).toBe(120);
    known.set(rows[2].key, 40);
    measure(120, budget);
    expect(budget.spent).toBe(40);
    known.set(rows[1].key, 68);
    known.set(rows[2].key, 30);
    rows.unshift(command("history"));
    first.close(64);
    expect(measure(120, budget)).toBe(24);
    expect(budget.anchor).toBe("a#segment:1");
    known.set(rows[0].key, 98);
    expect(measure(120, budget)).toBe(24);
  });
  it("bounds overlapping exits by one physical row's measured loss", () => {
    const { rows, known, first, budget, measure, group } = fixture();
    const row = rows[0];
    if (row.kind !== "hydrated") throw new Error("missing command");
    rows[0] = {
      ...row,
      model: {
        ...row.model,
        segments: [
          ...row.model.segments,
          { id: "second", kind: "text", markdown: "other", isStreaming: false },
        ],
      },
    };
    known.set(row.key, 188);
    measure(0, budget);
    first.close(20);
    known.set(row.key, 168);
    expect(measure(0, budget)).toBe(20);
    const second = group("second");
    const next = new ActivityReserve(
      { ...second.exit, row: row.key },
      rows[1].key,
      false,
      { prior: budget.remaining, previous: budget },
    );
    expect(measure(0, next)).toBe(20);
    first.close(64);
    second.close(64);
    known.set(row.key, 80);
    expect(measure(0, next)).toBe(108);
    known.set(row.key, 60);
    expect(measure(0, next)).toBe(128);
  });

  it.each([true, false])(
    "freezes only the remainder on loss with same-batch replacement %s",
    (same) => {
      const { rows, known, first, budget, measure } = fixture();
      measure(120, budget);
      first.close(64);
      rows.push(command("b"));
      known.set(rows[2].key, 40);
      expect(measure(120, budget)).toBe(24);
      rows.pop();
      if (!same) expect(measure(120, budget)).toBe(24);
      rows.push(command("c"));
      expect(measure(120, budget)).toBe(24);
      expect(budget.lost).toBe(true);
      expect(budget.provisional).toBe(120);
      known.set(rows[2].key, 30);
      expect(measure(120, budget)).toBe(24);
      expect(budget.provisional).toBe(0);
    },
  );
  it("credits only each window's remaining loss after an overlapping steer", () => {
    const { rows, known, first, budget, measure, group } = fixture();
    measure(120, budget);
    first.close(16);
    expect(measure(120, budget)).toBe(16);
    const second = group("b");
    rows.push(command("b"), message("b"));
    known.set(rows[2].key, 124);
    known.set(rows[3].key, 58);
    const next = new ActivityReserve(second.exit, rows[3].key, false, {
      prior: 16,
      previous: budget,
    });
    expect(measure(0, next)).toBe(16);
    first.close(32);
    second.close(20);
    expect(measure(0, next)).toBe(52);
    expect(next.anchor).toBe(rows[0].key);
    first.close(64);
    second.close(64);
    expect(measure(0, next)).toBe(128);
  });
});

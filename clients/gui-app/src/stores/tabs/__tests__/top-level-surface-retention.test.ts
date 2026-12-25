import { describe, expect, it } from "vitest";
import {
  type DraftRetention,
  MAX_RETAINED_TOP_LEVEL_SURFACES,
  advanceTopLevelSurfaceRecency,
  retainedTopLevelSurfaceKeys,
} from "@/stores/tabs/top-level-surface-retention";

const NO_DRAFTS: DraftRetention = {
  draftKeys: [],
  mountedKeys: new Set(),
};

describe("retainedTopLevelSurfaceKeys (pure)", () => {
  it("retains every key that is active or already in recency, under the cap", () => {
    const retained = retainedTopLevelSurfaceKeys(
      ["a", "b"],
      ["b"],
      ["a"],
      NO_DRAFTS,
    );
    expect(new Set(retained)).toEqual(new Set(["a", "b"]));
  });

  it("does not retain an available key that has never been active or recorded into recency", () => {
    const retained = retainedTopLevelSurfaceKeys(
      ["a", "b", "c"],
      ["c"],
      [],
      NO_DRAFTS,
    );
    expect(retained).toEqual(["c"]);
  });

  it("retains a brand-new key immediately once it is active, even with no recency history", () => {
    const retained = retainedTopLevelSurfaceKeys(
      ["a", "new"],
      ["new"],
      ["a"],
      NO_DRAFTS,
    );
    expect(new Set(retained)).toEqual(new Set(["a", "new"]));
  });

  it("pins the active key first and evicts the least-recently-active over the cap", () => {
    const retained = retainedTopLevelSurfaceKeys(
      ["0", "1", "2"],
      ["2"],
      ["1", "0"],
      NO_DRAFTS,
    );
    expect(retained).toEqual(["1", "2"]);
  });

  it("drops keys no longer available even if still in recency", () => {
    const retained = retainedTopLevelSurfaceKeys(
      ["a"],
      ["a"],
      ["a", "stale"],
      NO_DRAFTS,
    );
    expect(retained).toEqual(["a"]);
  });

  it("does not let an unavailable active key consume a retention slot", () => {
    const retained = retainedTopLevelSurfaceKeys(
      ["0", "1", "2"],
      ["stale-active"],
      ["2", "1", "0"],
      NO_DRAFTS,
    );
    expect(retained).toEqual(["1", "2"]);
  });

  it("applies one global cap across mixed-kind keys, not a per-kind cap", () => {
    const retained = retainedTopLevelSurfaceKeys(
      ["epic:old", "draft:1", "epic:new"],
      ["epic:new"],
      ["draft:1", "epic:old"],
      NO_DRAFTS,
    );
    expect(retained).toEqual(["draft:1", "epic:new"]);
    expect(retained).toHaveLength(MAX_RETAINED_TOP_LEVEL_SURFACES);
  });
});

describe("retainedTopLevelSurfaceKeys with unsaved drafts", () => {
  const available = ["a", "b", "c", "d", "e"];
  const recency = ["d", "c", "b", "a"];

  it("keeps a mounted draft tab past the cap without taking a normal slot", () => {
    const retained = retainedTopLevelSurfaceKeys(available, ["e"], recency, {
      draftKeys: ["a"],
      mountedKeys: new Set(["a", "d", "e"]),
    });
    expect(retained).toEqual(["a", "d", "e"]);
  });

  it("does not bring back a draft tab that was already evicted", () => {
    const retained = retainedTopLevelSurfaceKeys(available, ["e"], recency, {
      draftKeys: ["a"],
      mountedKeys: new Set(["d", "e"]),
    });
    expect(retained).toEqual(["d", "e"]);
  });

  it("keeps the most recently used draft tabs when there are more than the allowance", () => {
    const retained = retainedTopLevelSurfaceKeys(available, ["e"], recency, {
      draftKeys: ["a", "b", "c"],
      mountedKeys: new Set(available),
    });
    expect(retained).toEqual(["b", "c", "d", "e"]);
  });
});

describe("advanceTopLevelSurfaceRecency (pure)", () => {
  it("moves active keys to the front, preserving the relative order of the rest", () => {
    const next = advanceTopLevelSurfaceRecency(["b"], ["a", "b", "c"]);
    expect(next).toEqual(["b", "a", "c"]);
  });

  it("is idempotent for repeated calls with the same active keys", () => {
    const once = advanceTopLevelSurfaceRecency(["b"], ["a", "b", "c"]);
    const twice = advanceTopLevelSurfaceRecency(["b"], once);
    expect(twice).toEqual(once);
  });

  it("appends a brand-new active key without dropping prior recency", () => {
    const next = advanceTopLevelSurfaceRecency(["new"], ["a", "b"]);
    expect(next).toEqual(["new", "a", "b"]);
  });
});

import { afterEach, describe, expect, it } from "vitest";
import {
  __resetEpicDraftGuardForTests,
  setEpicDraftHeld,
} from "@/lib/epics/epic-draft-guard";
import { tabRefKey } from "@/stores/tabs/layout";
import type { HeaderTab } from "@/stores/tabs/types";
import {
  type DraftRetention,
  MAX_RETAINED_TOP_LEVEL_SURFACES,
  advanceTopLevelSurfaceRecency,
  draftHoldingSurfaceKeys,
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

function epicTab(id: string, epicId: string): HeaderTab {
  return {
    kind: "epic",
    id,
    epicId,
    hostId: null,
    route: `/epics/${epicId}`,
    name: id,
    icon: null,
    canClose: true,
    canDuplicate: true,
    canOpenInNewWindow: true,
  };
}

describe("retainedTopLevelSurfaceKeys with unsaved drafts", () => {
  const available = ["a", "b", "c", "d", "e"];
  const recency = ["d", "c", "b", "a"];

  afterEach(() => {
    __resetEpicDraftGuardForTests();
  });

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
    const moreAvailable = ["a", "b", "c", "d", "e", "f"];
    const retained = retainedTopLevelSurfaceKeys(
      moreAvailable,
      ["f"],
      ["e", "d", "c", "b", "a"],
      {
        draftKeys: ["a", "b", "c", "d"],
        mountedKeys: new Set(moreAvailable),
      },
    );
    expect(retained).toEqual(["b", "c", "d", "e", "f"]);
  });

  it("keeps both tabs of a drafting task plus another drafting task within the allowance", () => {
    const tabs = [
      epicTab("tab-1a", "epic-1"),
      epicTab("tab-1b", "epic-1"),
      epicTab("tab-2", "epic-2"),
      epicTab("tab-3", "epic-3"),
      epicTab("tab-4", "epic-4"),
    ];
    setEpicDraftHeld("epic-1", "draft-1", true);
    setEpicDraftHeld("epic-2", "draft-2", true);
    const keys = tabs.map(tabRefKey);

    const retained = retainedTopLevelSurfaceKeys(
      keys,
      ["epic:tab-4"],
      ["epic:tab-3", "epic:tab-2", "epic:tab-1b", "epic:tab-1a"],
      {
        draftKeys: draftHoldingSurfaceKeys(tabs),
        mountedKeys: new Set(keys),
      },
    );

    expect(retained).toEqual([
      "epic:tab-1a",
      "epic:tab-1b",
      "epic:tab-2",
      "epic:tab-3",
      "epic:tab-4",
    ]);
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

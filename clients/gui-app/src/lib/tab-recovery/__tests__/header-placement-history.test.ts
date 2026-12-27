import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import type { SplitStripItem } from "@/stores/tabs/layout";
import { closedHeaderPlacementSchema } from "../header-layout";
import {
  configureTabRecoveryHistory,
  flushTabRecoveryHistory,
  recordClosedHeaderTab,
  resetTabRecoveryHistory,
  useTabRecoveryHistory,
  type ClosedHeaderTab,
} from "../history";

const ACCOUNT = "header-placement-account";
const WINDOW = "header-placement-window";

function setWindow(windowId: string): void {
  Reflect.set(globalThis, "runnerHost", { windows: { windowId } });
}

function emptyCanvas() {
  return {
    root: null,
    activePaneId: null,
    tilesByInstanceId: {},
    sizesByGroupId: {},
  } as const;
}

function placementSplit(): SplitStripItem {
  return {
    kind: "split",
    id: "placement-split",
    left: { kind: "tab", ref: { kind: "epic", id: "placement-epic" } },
    right: { kind: "empty" },
    focusedSide: "left",
    routeBackingSide: "left",
    leftRatio: 0.63,
  };
}

beforeEach(async () => {
  installFreshIndexedDb();
  setWindow(WINDOW);
  await resetTabRecoveryHistory();
  await configureTabRecoveryHistory(null);
  await configureTabRecoveryHistory(ACCOUNT);
  useTabRecoveryHistory.setState({ entries: [], ready: true });
});

afterEach(async () => {
  await resetTabRecoveryHistory();
});

describe("closed header placement history", () => {
  it("leaves ordinary tab entries free of placement metadata", () => {
    const item: ClosedHeaderTab = {
      kind: "epic",
      tab: { epicId: "plain-epic", tabId: "plain-tab", name: "Plain" },
      canvas: emptyCanvas(),
      index: 2,
    };

    recordClosedHeaderTab(item);

    const entry = useTabRecoveryHistory.getState().entries.at(0);
    if (entry === undefined) {
      throw new Error("expected a plain header recovery entry");
    }
    expect(entry.items).toEqual([item]);
    expect(entry.items[0]).not.toHaveProperty("placement");
  });

  it("round-trips split placement through hydration", async () => {
    const ref = { kind: "epic" as const, id: "placement-epic" };
    const item: ClosedHeaderTab = {
      kind: "epic",
      tab: { epicId: ref.id, tabId: ref.id, name: "Placement" },
      canvas: emptyCanvas(),
      index: 1,
      placement: { split: placementSplit() },
    };

    recordClosedHeaderTab(item);
    await flushTabRecoveryHistory();

    // Resetting the in-memory history models a reload; the persisted envelope
    // is parsed back into the same optional placement shape.
    await resetTabRecoveryHistory();
    setWindow(WINDOW);
    await configureTabRecoveryHistory(ACCOUNT);

    const entry = useTabRecoveryHistory.getState().entries.at(0);
    if (entry === undefined) {
      throw new Error("expected the hydrated placement entry");
    }
    expect(entry.items).toEqual([item]);
  });

  it("keeps the split of a journal entry an older build wrote with a customization and group", () => {
    const split = placementSplit();

    expect(
      closedHeaderPlacementSchema.parse({
        split,
        customization: { groupId: "placement-group" },
        group: { name: "Placement group", color: "#8ab4f8", collapsed: true },
      }),
    ).toEqual({ split });
  });

  it("drops a persisted split with an unknown ref on either side", () => {
    const split = (side: unknown) => ({
      split: {
        kind: "split",
        id: "s",
        left: side,
        right: { kind: "empty" },
        focusedSide: "left",
        routeBackingSide: "left",
        leftRatio: 0.5,
      },
    });

    expect(
      closedHeaderPlacementSchema.parse(
        split({ kind: "tab", ref: { kind: "unknown", id: "unknown" } }),
      ),
    ).toEqual({});
    expect(
      closedHeaderPlacementSchema.parse(
        split({
          kind: "unavailable",
          previousRef: { kind: "unknown", id: "unknown" },
          label: "Unknown",
        }),
      ),
    ).toEqual({});

    // Every recoverable kind still parses, so the subtraction removed exactly
    // one member and did not narrow the schema by accident.
    for (const kind of ["epic", "draft", "history", "settings"] as const) {
      const placement = split({ kind: "tab", ref: { kind, id: `${kind}-1` } });
      expect(closedHeaderPlacementSchema.parse(placement)).toEqual(placement);
    }
  });
});

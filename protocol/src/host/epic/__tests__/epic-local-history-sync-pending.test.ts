import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { localHistoryReadResponseSchema } from "@traycer/protocol/host/epic/local-history";

describe("epic.localHistory.read first-sync status", () => {
  it("adds pending ids at @1.1 and leaves the frozen @1.0 response unchanged", () => {
    const line = hostRpcRegistry["epic.localHistory.read"][1];
    expect(line.latestMinor).toBe(1);
    expect(Object.keys(line.versions)).toEqual(["0", "1"]);
    expect(line.versions[1].upgradeFromPreviousVersion).not.toBeNull();
    const response = {
      complete: true,
      willComplete: true,
      localHomeRows: [],
      preservedRows: [],
      tombstonedEpicIds: [],
      localRows: "none",
      syncPendingTaskIds: ["task-a"],
    };
    expect(
      line.versions[0].contract.responseSchema.parse(response),
    ).not.toHaveProperty("syncPendingTaskIds");
    expect(
      localHistoryReadResponseSchema.parse(response).syncPendingTaskIds,
    ).toEqual(["task-a"]);
  });
});

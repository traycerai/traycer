import { describe, expect, it } from "vitest";
import { droppedPathOfCodeRun } from "@traycer/protocol/common/dropped-path";
import { DROPPED_PATH_RECORD as droppedPath } from "./dropped-path-test-support";

describe("droppedPathOfCodeRun", () => {
  it("keeps facts for one matching code piece and declines edits, joins and malformed facts", () => {
    expect(
      droppedPathOfCodeRun([{ text: droppedPath.text, droppedPath }]),
    ).toEqual(droppedPath);
    expect(
      droppedPathOfCodeRun([{ text: "data/orders.csvx", droppedPath }]),
    ).toBeNull();
    expect(
      droppedPathOfCodeRun([
        { text: "data/", droppedPath },
        { text: "orders.csv", droppedPath },
      ]),
    ).toBeNull();
    expect(
      droppedPathOfCodeRun([
        { text: droppedPath.text, droppedPath: { hostId: "H1" } },
      ]),
    ).toBeNull();
  });
});

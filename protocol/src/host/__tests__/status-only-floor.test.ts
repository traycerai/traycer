import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkCompatibility } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { STATUS_ONLY_FLOOR_MANIFEST } from "@traycer/protocol/host/status-only-floor";
import { releasedCliFloorManifests } from "./__fixtures__/released-cli-floor-manifests";

describe("status-only floor", () => {
  it.each(releasedCliFloorManifests)(
    "keeps $release compatible with the status-only open acknowledgement",
    ({ manifest }) => {
      expect(
        checkCompatibility(
          hostRpcRegistry,
          manifest,
          STATUS_ONLY_FLOOR_MANIFEST,
          "client",
        ),
      ).toEqual({ ok: true });
    },
  );

  it.each(releasedCliFloorManifests)(
    "serves host.status at the $release minor",
    ({ manifest }) => {
      expect(
        Object.hasOwn(
          hostRpcRegistry["host.status"][1].versions,
          manifest["host.status"].minor,
        ),
      ).toBe(true);
    },
  );

  it("is the cli-v1.5.4 floor manifest", () => {
    expect(STATUS_ONLY_FLOOR_MANIFEST).toEqual(
      releasedCliFloorManifests.find((entry) => entry.release === "cli-v1.5.4")
        ?.manifest,
    );
  });

  it("keeps the frozen manifest bytes unchanged", () => {
    const bytes = readFileSync(
      new URL("../status-only-floor.ts", import.meta.url),
    );
    const digest = createHash("sha256").update(bytes).digest("hex");
    expect(digest).toBe(
      "fd4987c993f80d39ad78c3efd7bda9b119b79d2ce72ad66a49155dba8833692e",
    );
  });
});

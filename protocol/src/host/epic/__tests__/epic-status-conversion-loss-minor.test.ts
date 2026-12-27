import { describe, expect, it } from "vitest";
import {
  EPIC_STATUS_ARTIFACT_PAIR_MINOR,
  EPIC_STATUS_CONVERSION_LOSS_MINOR,
  epicStatusFrameForNegotiatedMinor,
  epicStatusSubscribeServerFrameSchemaV14,
  epicStatusSubscribeServerFrameSchemaV15,
  epicStatusSubscribeV15,
} from "../status-subscribe";
import { hostStreamRpcRegistry } from "../../registry";
import { STATUS_SNAPSHOT_V13 } from "./epic-status-snapshot-fixture";

const LOSS = {
  items: [
    { name: "Checkout spec", kind: "document", why: "older" },
    { name: "Architecture", kind: "canvas", why: "lost" },
    { name: "Image in Release notes", kind: "file", why: "lost" },
  ],
  more: 12,
} as const;

const SNAPSHOT_V15 = {
  ...STATUS_SNAPSHOT_V13,
  artifactPair: "state1",
  conversionLoss: LOSS,
} as const;

const SYNC_STATUS_V15 = {
  kind: "cloudSyncStatus",
  authorityEpoch: "epoch-1",
  status: "connected",
  conversionLoss: LOSS,
  hasBinaryPayload: false,
} as const;

describe("epic.status.subscribe@1.5", () => {
  it("installs epicStatusSubscribeV15 at EPIC_STATUS_CONVERSION_LOSS_MINOR", () => {
    const major = hostStreamRpcRegistry["epic.status.subscribe"][1];
    expect(major.latestMinor).toBeGreaterThanOrEqual(
      EPIC_STATUS_CONVERSION_LOSS_MINOR,
    );
    expect(major.versions[EPIC_STATUS_CONVERSION_LOSS_MINOR].contract).toBe(
      epicStatusSubscribeV15,
    );
    expect(epicStatusSubscribeV15.openRequestSchema).toBe(
      major.versions[0].contract.openRequestSchema,
    );
  });

  it.each([
    ["snapshot", SNAPSHOT_V15],
    ["cloudSyncStatus", SYNC_STATUS_V15],
  ])("parses conversionLoss on a @1.5 %s frame", (_label, frame) => {
    expect(epicStatusSubscribeServerFrameSchemaV15.parse(frame)).toMatchObject({
      conversionLoss: LOSS,
    });
  });

  it("refuses unknown item kinds, unknown reasons, or negative overflow counts", () => {
    for (const bad of [
      { items: [{ name: "Chat", kind: "chat", why: "lost" }], more: 0 },
      { items: [{ name: "Doc", kind: "document", why: "gone" }], more: 0 },
      { items: [], more: -1 },
    ]) {
      expect(
        epicStatusSubscribeServerFrameSchemaV15.safeParse({
          ...SNAPSHOT_V15,
          conversionLoss: bad,
        }).success,
      ).toBe(false);
    }
  });

  it("keeps conversionLoss for @1.5 peers and strips it for @1.4 and older peers", () => {
    const snapshot =
      epicStatusSubscribeServerFrameSchemaV15.parse(SNAPSHOT_V15);
    const sync = epicStatusSubscribeServerFrameSchemaV15.parse(SYNC_STATUS_V15);

    expect(
      epicStatusFrameForNegotiatedMinor(
        snapshot,
        EPIC_STATUS_CONVERSION_LOSS_MINOR,
      ),
    ).toEqual(snapshot);

    for (const frame of [snapshot, sync]) {
      const at14 = epicStatusFrameForNegotiatedMinor(
        frame,
        EPIC_STATUS_ARTIFACT_PAIR_MINOR,
      );
      expect(at14).not.toHaveProperty("conversionLoss");
      expect(
        epicStatusSubscribeServerFrameSchemaV14.safeParse(at14).success,
      ).toBe(true);

      const at10 = epicStatusFrameForNegotiatedMinor(frame, 0);
      expect(at10).not.toHaveProperty("conversionLoss");
    }
  });
});

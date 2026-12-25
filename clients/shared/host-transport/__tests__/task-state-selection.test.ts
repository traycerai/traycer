import { describe, expect, it } from "vitest";
import { offeredStreamVersion } from "@traycer/protocol/framework/capability-manifest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { EPIC_STATE_SUBSCRIBE_STREAM_DEFINITION } from "@traycer/protocol/host/epic/state-subscribe";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { CLIENT_SERVED_STREAM_MAJORS } from "../served-stream-majors";
import { TASK_STATE_SELECTION_SUPPORTED } from "../task-state-selection";

describe("TASK_STATE_SELECTION_SUPPORTED", () => {
  it("matches the answer derived from the full host stream registry", () => {
    const fullRegistryManifest = buildStreamManifest(
      hostStreamRpcRegistry,
      CLIENT_SERVED_STREAM_MAJORS,
    );
    expect(TASK_STATE_SELECTION_SUPPORTED).toBe(
      offeredStreamVersion(fullRegistryManifest["epic.state.subscribe"], 2) !==
        null,
    );
  });

  it("shares the epic.state.subscribe definition with hostStreamRpcRegistry", () => {
    // Same object reference ensures registry.ts spreads the shared definition
    // rather than keeping a duplicate literal that could drift.
    expect(hostStreamRpcRegistry["epic.state.subscribe"]).toBe(
      EPIC_STATE_SUBSCRIBE_STREAM_DEFINITION["epic.state.subscribe"],
    );
  });
});

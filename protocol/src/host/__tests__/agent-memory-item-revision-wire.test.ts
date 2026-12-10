import { describe, expect, it } from "vitest";
import { validateVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import {
  configAgentMemoriesGetUpgradeV10ToV11,
  configAgentMemoriesGetV10,
  configAgentMemoriesGetV11,
} from "../config/contracts";
import { hostRpcRegistry } from "../registry";

describe("agent memory read item revision", () => {
  it("preserves old hosts and projects the new field away for old apps", () => {
    const oldRead = {
      enabled: true,
      revision: 9,
      environmentId: "environment-a",
    };
    const upgraded =
      configAgentMemoriesGetUpgradeV10ToV11.upgradeResponse(oldRead);
    expect(configAgentMemoriesGetV11.responseSchema.parse(upgraded)).toEqual({
      ...oldRead,
      itemRevision: "legacy",
    });
    const newRead = { ...oldRead, itemRevision: 5 };
    expect(configAgentMemoriesGetV11.responseSchema.parse(newRead)).toEqual(
      newRead,
    );
    expect(configAgentMemoriesGetV10.responseSchema.parse(newRead)).toEqual(
      oldRead,
    );
    expect(
      configAgentMemoriesGetV11.responseSchema.parse({
        ...oldRead,
        itemRevision: null,
      }),
    ).toEqual({ ...oldRead, itemRevision: null });
    expect(
      configAgentMemoriesGetV11.responseSchema.parse({
        ...oldRead,
        itemRevision: "unavailable",
      }),
    ).toEqual({ ...oldRead, itemRevision: "unavailable" });
    expect(() =>
      validateVersionedRpcRegistry({
        "config.agentMemories.get": hostRpcRegistry["config.agentMemories.get"],
      }),
    ).not.toThrow();
  });
});

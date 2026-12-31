import { describe, expect, it } from "vitest";
import * as lifecycleConstants from "../lifecycle-constants";

describe("HOST_UPDATE_SERVICE_UNSTARTABLE_EXIT_CODE (renamed from _DISABLED_)", () => {
  it("the OLD name is no longer exported", () => {
    expect(
      (lifecycleConstants as Record<string, unknown>)
        .HOST_UPDATE_SERVICE_DISABLED_EXIT_CODE,
    ).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { validateVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  userSettingsGetV10,
  userSettingsMergeV10,
} from "@traycer/protocol/host/user-settings/contracts";

const CHANGE = { name: "theme.mode", value: "dark", onlyIfEmpty: false };

describe("user-settings protocol contracts", () => {
  it("keeps a value of any JSON kind, under any name", () => {
    const values = [null, false, 0, "", [1, "a"], { nested: { deep: null } }];
    for (const value of values) {
      const request = { changes: [{ ...CHANGE, name: "constructor", value }] };
      expect(userSettingsMergeV10.requestSchema.parse(request)).toEqual(
        request,
      );
      const response = { settings: { constructor: value }, revision: 1 };
      expect(userSettingsGetV10.responseSchema.parse(response)).toEqual(
        response,
      );
    }
  });

  it("refuses a change with no value or no onlyIfEmpty", () => {
    for (const change of [
      { name: CHANGE.name, onlyIfEmpty: false },
      { name: CHANGE.name, value: CHANGE.value },
    ]) {
      expect(
        userSettingsMergeV10.requestSchema.safeParse({ changes: [change] })
          .success,
      ).toBe(false);
    }
  });

  it("accepts a null revision for an account with no row, not a missing one", () => {
    const neverStored = { settings: {}, revision: null };
    expect(userSettingsGetV10.responseSchema.parse(neverStored)).toEqual(
      neverStored,
    );
    expect(
      userSettingsGetV10.responseSchema.safeParse({ settings: {} }).success,
    ).toBe(false);
  });

  it("registers both methods off the released floor with unsupported degrade", () => {
    expect(() =>
      validateVersionedRpcRegistry({
        "userSettings.get": hostRpcRegistry["userSettings.get"],
        "userSettings.merge": hostRpcRegistry["userSettings.merge"],
      }),
    ).not.toThrow();

    for (const method of ["userSettings.get", "userSettings.merge"] as const) {
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
      expect(hostRpcRegistry[method].degrade).toEqual({ kind: "unsupported" });
    }

    expect(hostRpcRegistry["userSettings.get"][1].versions[0].contract).toBe(
      userSettingsGetV10,
    );
    expect(hostRpcRegistry["userSettings.merge"][1].versions[0].contract).toBe(
      userSettingsMergeV10,
    );
  });
});

import "../../../task/__tests__/storage";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { describe, expect, it } from "vitest";
import { type RateLimitWarning, warningFor } from "../limit-warning";

type Status = ProviderProfile["rateLimitStatus"];

function account(id: string, rateLimitStatus: Status): ProviderProfile {
  return {
    profileId: id,
    enabled: true,
    kind: "managed",
    authType: "oauth",
    label: id,
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus,
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
  };
}

/** The warning while `current` is chosen beside the other accounts. */
function warned(current: Status, others: readonly Status[]) {
  return warningFor(
    [
      account("current", current),
      ...others.map((status, index) => account(`other-${index}`, status)),
    ],
    "current",
    () => null,
  );
}

function choices(warning: RateLimitWarning | null) {
  return warning?.choices.map(({ profileId, selectable, better }) => ({
    profileId,
    selectable,
    better,
  }));
}

describe("warningFor", () => {
  it("stays quiet with one account, or while the chosen one has no limit", () => {
    expect(warned("hard_limit", [])).toBeNull();
    expect(warned("ok", ["hard_limit"])).toBeNull();
  });

  it("offers only an account known to have more left", () => {
    const warning = warned("near_limit", ["ok", "near_limit"]);
    expect(choices(warning)).toEqual([
      { profileId: "other-0", selectable: true, better: true },
      { profileId: "other-1", selectable: false, better: false },
    ]);
    expect(warning?.unread).toBeNull();
  });

  it("asks to read an unknown account only when none is known to be better", () => {
    const alone = warned("near_limit", ["unknown"]);
    expect(choices(alone)).toEqual([
      { profileId: "other-0", selectable: true, better: false },
    ]);
    expect(alone?.unread?.profileId).toBe("other-0");

    expect(warned("near_limit", ["unknown", "ok"])?.unread).toBeNull();
  });

  it("changes its key when a choice turns out better, not when it turns out no better", () => {
    const unknown = warned("near_limit", ["unknown"])?.key;
    expect(warned("near_limit", ["near_limit"])?.key).toBe(unknown);
    expect(warned("near_limit", ["ok"])?.key).not.toBe(unknown);
  });
});

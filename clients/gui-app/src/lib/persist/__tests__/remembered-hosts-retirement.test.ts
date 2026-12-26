import { afterEach, describe, expect, it } from "vitest";
import { rememberedHostsKey } from "@/lib/persist/keys";
import { forgetAccountPreferenceBuckets } from "@/lib/persist/preference-storage";

const ACCOUNT_ID = "user:retired-account";
const KEY = rememberedHostsKey(ACCOUNT_ID);

afterEach(() => {
  window.localStorage.removeItem(KEY);
});

describe("remembered host preference retirement", () => {
  it("removes the remembered list when an account preference bucket is forgotten", () => {
    window.localStorage.setItem(KEY, "[]");
    forgetAccountPreferenceBuckets({
      accountId: ACCOUNT_ID,
      legacyEmail: null,
    });
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });
});

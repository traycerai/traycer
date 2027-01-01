import { describe, expect, it } from "vitest";
import { signInAddress } from "../sign-in-address";

describe("signInAddress", () => {
  it.each([
    ["/epics/a/b", "/login?redirectTo=%2Fepics%2Fa%2Fb"],
    ["/", "/login?redirectTo=%2F"],
  ])("names the page to come back to from %s", (pathname, address) => {
    expect(signInAddress({ pathname, search: "", hash: "" })).toBe(address);
  });

  it("brings the search and the hash back as they were, in one parameter", () => {
    const page = new URL(
      "https://app.traycer.ai/task/1?q=a%26b+c&redirectTo=%2Fx#part=2&z",
    );
    const address = new URL(signInAddress(page), page.origin);

    expect([...address.searchParams]).toEqual([
      ["redirectTo", "/task/1?q=a%26b+c&redirectTo=%2Fx#part=2&z"],
    ]);
    expect(address.hash).toBe("");
  });
});

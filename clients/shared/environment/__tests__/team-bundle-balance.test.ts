import { describe, expect, it } from "vitest";
import {
  readTeamBundleRemaining,
  readTeamCredits,
} from "../team-bundle-balance";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const bundleSummary = { bundleRemaining: 4.5 };

describe("readTeamBundleRemaining", () => {
  it.each([
    {
      name: "adds sandbox offers to the team's bundles",
      body: { bundleSummary, sandboxOfferRemaining: 1.75 },
      expected: 6.25,
    },
    {
      name: "keeps the bundles from an older server",
      body: { bundleSummary },
      expected: 4.5,
    },
    {
      name: "ignores a malformed offer amount",
      body: { bundleSummary, sandboxOfferRemaining: "3" },
      expected: 4.5,
    },
    {
      name: "ignores a negative offer amount",
      body: { bundleSummary, sandboxOfferRemaining: -1 },
      expected: 4.5,
    },
    {
      name: "keeps the balance unknown without a bundle summary",
      body: { sandboxOfferRemaining: 5 },
      expected: null,
    },
  ])("$name", async ({ body, expected }) => {
    const cloud = {
      ...createEnvironmentCloud("token"),
      transport: async () => ({ status: 200, text: JSON.stringify(body) }),
    };
    expect(await readTeamBundleRemaining(cloud, "acme")).toBe(expected);
  });
});

it("counts the team's sandbox offers in the credits it reads for a named team", async () => {
  const cloud = {
    ...createEnvironmentCloud("token"),
    transport: async () => ({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        isOrgAdmin: false,
        bundleSummary,
        sandboxOfferRemaining: 1.75,
      }),
    }),
  };
  expect(await readTeamCredits(cloud, { id: "team-1", slug: "acme" })).toEqual({
    remaining: 6.25,
    isOrgAdmin: false,
  });
});

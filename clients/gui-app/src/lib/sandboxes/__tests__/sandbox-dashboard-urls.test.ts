import { describe, expect, it } from "vitest";
import {
  seatsManagementUrl,
  teamBillingUrl,
  teamConnectorsUrl,
} from "@/components/settings/members/dashboard-urls";
import {
  sandboxAddCreditsUrl,
  sandboxTeamUsageUrl,
} from "@/lib/sandboxes/sandbox-row-lines";

const SIGN_IN = "https://platform.example.dev/sign-in";
const ORIGIN = "https://platform.example.dev";

// The routes the dashboard serves for a team, by exact value.
describe("the dashboard's team routes", () => {
  it("opens the team's usage under its environment", () => {
    expect(sandboxTeamUsageUrl(SIGN_IN, "acme")).toBe(
      `${ORIGIN}/dashboard/team/acme/environment/usage`,
    );
  });

  it("keeps the other team routes where the dashboard serves them", () => {
    expect(
      sandboxAddCreditsUrl(SIGN_IN, {
        kind: "team",
        teamId: "team-1",
        teamName: "acme",
      }),
    ).toBe(`${ORIGIN}/dashboard/team/acme/billing?from=app`);
    expect(seatsManagementUrl(SIGN_IN, "acme")).toBe(
      `${ORIGIN}/dashboard/team/acme/seat-management`,
    );
    expect(teamBillingUrl(SIGN_IN, "acme")).toBe(
      `${ORIGIN}/dashboard/team/acme/billing`,
    );
    expect(teamConnectorsUrl(SIGN_IN, "acme")).toBe(
      `${ORIGIN}/dashboard/team/acme/connectors`,
    );
  });
});

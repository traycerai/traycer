import "./team-provider-profiles-test-support";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { profileOfferCases } from "../../panels/__tests__/profile-offer-cases";
import {
  mountTeamPageThroughBoundary,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
} from "./team-configuration-test-support";
import { negotiateMethods, reachableHost } from "./mcp-skills-test-support";
import {
  claudeLoginProviderRow,
  handlers,
  railButton,
} from "./team-providers-test-support";
import { renderAdmittedTeamPage } from "./team-provider-boundary-render-support";

async function openTeamProviders({
  providerId,
  loginCapability,
}: (typeof profileOfferCases)[number]) {
  teamProfileRecordHttpBoundary.list = {
    status: 200,
    body: teamProfileRecordsBody([]),
  };
  const harness = mountTeamPageThroughBoundary(
    "admin",
    {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "providers.list": () => ({
        providers: [
          { ...claudeLoginProviderRow(), providerId, loginCapability },
        ],
        native: null,
        offersSignIns: true,
      }),
    },
    "providers",
  );
  negotiateMethods({
    "providers.startLogin": { major: 1, minor: 5 },
    "providers.awaitLogin": { major: 2, minor: 5 },
  });
  await renderAdmittedTeamPage(harness);
  await waitFor(() => {
    expect(harness.paramsOf("providers.list").length).toBeGreaterThan(0);
  });
}

/** A provider with a key opens on Account, so the tab is always chosen. */
async function openProfilesOf(
  name: string,
  profilesTab: string,
): Promise<void> {
  await userEvent.click(railButton(name));
  await userEvent.click(await screen.findByRole("tab", { name: profilesTab }));
  expect(await screen.findByText("No profiles yet")).toBeTruthy();
}

function profilesSection(): HTMLElement {
  const section = screen
    .getByRole("heading", { name: "Profiles" })
    .closest("section");
  if (section === null) throw new Error("expected the Profiles section");
  return section;
}

describe("Add a profile on a team's Providers page", () => {
  it.each(profileOfferCases)("$name: enabled to $teamNow", async (row) => {
    await openTeamProviders(row);
    await openProfilesOf(row.name, row.profilesTab);
    const section = within(profilesSection());
    const name = "Add a profile";
    if (row.teamNow === "hidden") {
      expect(section.queryByRole("button", { name })).toBeNull();
    } else {
      expect(section.getByRole("button", { name })).toHaveProperty(
        "disabled",
        false,
      );
    }
  });
});

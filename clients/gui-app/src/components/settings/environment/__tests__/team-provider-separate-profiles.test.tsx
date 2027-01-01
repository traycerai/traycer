import "./team-provider-profiles-test-support";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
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

type ProviderRow = ProvidersListResponse["providers"][number];

function rowOf(
  providerId: "claude-code" | "devin" | "kiro",
  row: Partial<ProviderRow>,
): ProviderRow {
  return { ...claudeLoginProviderRow(), providerId, ...row };
}

const ROWS: readonly ProviderRow[] = [
  rowOf("claude-code", {}),
  // Devin signs in through a browser and has one account per computer.
  rowOf("devin", {}),
  // Kiro has separate profiles, but signs in from a terminal only.
  rowOf("kiro", {
    loginCapability: {
      oauthArgs: null,
      token: null,
      codePaste: null,
      terminalLogin: {},
      remoteSafe: null,
      selfOpensBrowser: null,
    },
  }),
];

async function openTeamProviders() {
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
        providers: [...ROWS],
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
async function openProfilesOf(name: string): Promise<void> {
  await userEvent.click(railButton(name));
  await userEvent.click(
    await screen.findByRole("tab", { name: "Profiles & Limits" }),
  );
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
  it("is offered for a provider whose computer can sign a separate profile in", async () => {
    await openTeamProviders();
    await openProfilesOf("Claude Code");

    expect(
      within(profilesSection()).getByRole("button", { name: "Add a profile" }),
    ).toBeTruthy();
  });

  it.each([
    { name: "Devin", why: "a computer holds one account of it" },
    { name: "Kiro", why: "the computer signs it in from a terminal only" },
  ])("is not offered for $name: $why", async ({ name }) => {
    await openTeamProviders();
    await openProfilesOf(name);

    await waitFor(() => {
      expect(
        within(profilesSection()).queryByRole("button", {
          name: "Add a profile",
        }),
      ).toBeNull();
    });
  });
});

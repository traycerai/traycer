import {
  installProvidersPanelHooks,
  openProfilesTab,
  profile,
  providerMocks,
  providerState,
  render,
  type ProvidersListEnvelope,
} from "./providers-settings-panel-fixture";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";

type ProviderRow = ProvidersListEnvelope["providers"][number];

const BROWSER_SIGN_IN: ProviderRow["loginCapability"] = {
  oauthArgs: ["login"],
  token: null,
  codePaste: null,
  terminalLogin: null,
  remoteSafe: {},
  selfOpensBrowser: {},
};

const TERMINAL_SIGN_IN: ProviderRow["loginCapability"] = {
  oauthArgs: null,
  token: null,
  codePaste: null,
  terminalLogin: {},
  remoteSafe: null,
  selfOpensBrowser: null,
};

/** A provider this computer is signed in to. */
function signedInRow(
  providerId: "codex" | "kimi" | "opencode",
  loginCapability: ProviderRow["loginCapability"],
): ProviderRow {
  return {
    ...providerState({
      providerId,
      selected: { kind: "bundled" },
      candidates: [
        {
          kind: "bundled",
          path: `/opt/traycer/bin/${providerId}`,
          version: "1.0.0",
          available: true,
          versionPending: false,
        },
      ],
      envOverrides: [],
      profiles: [
        profile({
          profileId: "ambient",
          kind: "ambient",
          label: "Terminal account",
          email: null,
          tier: null,
          authStatus: "configured",
          duplicateOfProfileId: null,
          ambientDriftNotice: null,
        }),
      ],
    }),
    loginCapability,
  };
}

function openProfilesOf(row: ProviderRow): void {
  providerMocks.listResult.data = { providers: [row] };
  render(
    <TooltipProvider>
      <ProvidersSettingsPanel />
    </TooltipProvider>,
  );
  openProfilesTab();
  expect(screen.getByText("Profiles")).toBeDefined();
}

describe("Add a profile on a computer's own Providers page", () => {
  installProvidersPanelHooks();

  it("is offered for a provider the computer can hold a separate profile of", () => {
    openProfilesOf(signedInRow("codex", BROWSER_SIGN_IN));

    expect(
      screen
        .getByRole("button", { name: "Add a profile" })
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(
      screen.getByRole("menuitem", { name: "Add a profile" }),
    ).toBeDefined();
  });

  it("is not offered, as a button or in the list, for Kimi, which has one account per computer", () => {
    openProfilesOf(signedInRow("kimi", BROWSER_SIGN_IN));

    expect(screen.queryByRole("button", { name: "Add a profile" })).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "Add a profile" }),
    ).toBeNull();
  });

  it("stays switched off, with its hint, for a provider that signs in from a terminal", () => {
    openProfilesOf(signedInRow("opencode", TERMINAL_SIGN_IN));

    expect(
      screen
        .getByRole("button", { name: "Add a profile" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen.getByText(/^OpenCode is signed in from a terminal\./),
    ).toBeDefined();
  });
});

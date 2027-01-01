import {
  fullTabs,
  installProvidersPanelHooks,
  selectTab,
  profile,
  providerMocks,
  providerState,
  render,
  type ProvidersListEnvelope,
} from "./providers-settings-panel-fixture";
import { profileOfferCases } from "./profile-offer-cases";
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";

type ProviderRow = ProvidersListEnvelope["providers"][number];

function signedInRow({
  providerId,
  loginCapability,
  personalPage,
}: (typeof profileOfferCases)[number]): ProviderRow {
  return {
    ...providerState({
      providerId,
      selected: { kind: "bundled" },
      candidates: [
        {
          kind: "bundled",
          path: `/opt/traycer/bin/${providerId}`,
          version: "3.0.0",
          available: true,
          versionPending: false,
        },
      ],
      envOverrides: [],
      nativeCapabilities:
        personalPage === "neither"
          ? { ...fullTabs, supportedTabs: ["general", "env"] }
          : fullTabs,
      profiles:
        personalPage === "tab"
          ? []
          : [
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
    <TooltipProvider delayDuration={0}>
      <ProvidersSettingsPanel />
    </TooltipProvider>,
  );
}

describe("Add a profile on a computer's own Providers page", () => {
  installProvidersPanelHooks();

  it.each(profileOfferCases)(
    "$name: $personalBefore to $personalNow",
    async (row) => {
      openProfilesOf(signedInRow(row));
      if (row.personalPage === "neither") {
        expect(
          screen.queryByRole("tab", { name: "Profiles & Limits" }),
        ).toBeNull();
      } else {
        selectTab(row.profilesTab);
        expect(
          screen.queryByText("Profiles", { selector: "div" }) !== null,
        ).toBe(row.personalPage === "section");
      }
      for (const role of ["button", "menuitem"]) {
        const name = "Add a profile";
        if (row.personalNow === "hidden") {
          expect(screen.queryByRole(role, { name })).toBeNull();
          continue;
        }
        const control = screen.getByRole(role, { name });
        expect(control).toHaveProperty(
          "disabled",
          row.personalNow === "disabled",
        );
        if (row.personalNow === "disabled") {
          const trigger = control.parentElement;
          if (!trigger) throw new Error("missing tooltip trigger");
          fireEvent.focus(trigger);
          const hint = await screen.findByRole("tooltip");
          expect(hint.textContent).toContain(
            row.name + " is signed in from a terminal.",
          );
          fireEvent.blur(trigger);
        }
      }
    },
  );
});

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProfileDropdownWithOpenHandle } from "../profile-dropdown";
import { resolveProfilePin } from "../provider-profile-model";
import { legacyProfile } from "./profile-pin-fixtures";

const main = legacyProfile({
  profileId: "main",
  label: "Main",
  kind: "managed",
  enabled: true,
  authStatus: "authenticated",
});
const profiles: readonly ProviderProfile[] = [
  {
    ...main,
    profileId: "off",
    label: "Archived",
    enabled: false,
    otherNames: ["Studio"],
  },
  { ...main, profileId: "full", label: "Full", rateLimitStatus: "hard_limit" },
  {
    ...main,
    profileId: "partial",
    label: "Partial",
    rateLimitStatus: "hard_limit",
    rateLimitLimitedScopes: [{ family: "Gemini", severity: "hard_limit" }],
  },
  {
    ...main,
    profileId: "expired",
    label: "Expired",
    auth: { ...main.auth, status: "unauthenticated" },
  },
  { ...main, rateLimitStatus: "hard_limit" },
];

async function openPicker() {
  const select = vi.fn(),
    manage = vi.fn();
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <ProfileDropdownWithOpenHandle
        providerLabel="Codex"
        profiles={profiles}
        pin={resolveProfilePin(profiles, [], "main")}
        onSelectProfile={select}
        onManageProfiles={manage}
        openHandle={null}
        unresolvedTriggerProfile={null}
        onCreateProfile={vi.fn()}
        createProfileDisabled={false}
        createProfileDisabledReason={undefined}
        shortcutHintForIndex={(index) => ({
          label: "Shortcut " + String(index + 1),
          digit: String(index + 1),
        })}
        profileEnablementPending={null}
        contentContainer={null}
        onCloseAutoFocus={null}
        usagePresentation={null}
        eligibilityControls={null}
        admissionByProfileId={null}
        showTerminalBadge
        terminalComputerName={null}
        offersSignIns={false}
      />
    </TooltipProvider>,
  );
  await user.click(screen.getByRole("button", { name: "Codex profile: Main" }));
  const menu = await screen.findByRole("menu");
  const search = within(menu).getByRole("searchbox", {
    name: "Search profiles",
  });
  return { user, menu, search, select, manage };
}

describe("the model picker's profile list", () => {
  afterEach(cleanup);
  it("keeps the selection and a partially limited account visible and the rest behind their groups", async () => {
    const { user, menu, select, manage } = await openPicker();
    const items = within(menu);
    expect(items.getAllByRole("menuitem")[0]).toBe(
      items.getByRole("menuitem", { name: "Main", current: true }),
    );
    expect(items.getByRole("menuitem", { name: "Partial" })).toBeDefined();
    expect(items.queryByRole("menuitem", { name: "Full" })).toBeNull();
    expect(items.queryByRole("menuitem", { name: /Expired/ })).toBeNull();
    await user.click(items.getByRole("menuitem", { name: /At limit/ }));
    expect(items.getByRole("menuitem", { name: "Full" })).toBeDefined();
    await user.click(items.getByRole("menuitem", { name: /Needs sign-in/ }));
    expect(items.getByRole("menuitem", { name: /Expired/ })).toBeDefined();
    await user.click(items.getByRole("menuitem", { name: "Manage profiles" }));
    expect(manage).toHaveBeenCalledOnce();
    expect(select).not.toHaveBeenCalled();
  });
  it("finds a disabled profile by another name and never commits it", async () => {
    const { user, menu, search, select } = await openPicker();
    expect(document.activeElement).toBe(search);
    await user.keyboard("STUDIO");
    const row = within(menu).getByRole("menuitem", { name: /Archived/ });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    await user.click(row);
    await user.keyboard("{Enter}");
    expect(select).not.toHaveBeenCalled();
    await user.type(search, "x");
    expect(within(menu).getByText("No matching profiles")).toBeDefined();
  });
  it("keeps the original digit mapping through filtering and selects from search", async () => {
    const { user, search, select, menu } = await openPicker();
    expect(within(menu).queryByText(/Shortcut 2/)).toBeNull();
    await user.click(
      within(menu).getByRole("menuitem", {
        name: "Profile keyboard shortcuts",
      }),
    );
    await user.type(search, "par");
    const row = within(menu).getByRole("menuitem", { name: "Partial" });
    expect(within(row).getByText("Shortcut 2")).toBeDefined();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(row);
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(search);
    await user.keyboard("{Enter}");
    expect(select.mock.calls).toEqual([["partial"]]);
  });
});

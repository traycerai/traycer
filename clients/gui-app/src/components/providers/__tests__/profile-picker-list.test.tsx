import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProfileDropdownWithOpenHandle } from "../profile-dropdown";
import {
  PROFILE_DISABLED_HINT,
  resolveProfilePin,
} from "../provider-profile-model";
import { legacyProfile } from "./profile-pin-fixtures";

const main = legacyProfile({
  profileId: "main",
  label: "Main",
  kind: "managed",
  enabled: true,
  authStatus: "authenticated",
});
// Host order; the picker regroups it.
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
const PROFILE_ROW = /^(Main|Partial|Full|Expired|Archived)\b/;

async function openPicker(input: {
  readonly checkedProfileId: string;
  readonly onSignInProfile: ((profileId: string | null) => void) | null;
}) {
  const select = vi.fn(),
    manage = vi.fn();
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <ProfileDropdownWithOpenHandle
        providerLabel="Codex"
        profiles={profiles}
        pin={resolveProfilePin(profiles, [], input.checkedProfileId)}
        onSelectProfile={select}
        onManageProfiles={manage}
        onSignInProfile={input.onSignInProfile}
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
  await user.click(screen.getByRole("button", { name: /^Codex profile:/ }));
  const menu = await screen.findByRole("menu");
  const search = within(menu).getByRole("searchbox", {
    name: "Search profiles",
  });
  return { user, menu, search, select, manage };
}

/** Each profile row's name, up to its first comma, in list order. */
function rowNames(container: HTMLElement): string[] {
  return within(container)
    .queryAllByRole("menuitem", { name: PROFILE_ROW })
    .map((row) => (row.getAttribute("aria-label") ?? "").split(",")[0]);
}

function section(menu: HTMLElement, name: string): HTMLElement {
  return within(menu).getByRole("group", { name });
}

describe("the model picker's profile list", () => {
  afterEach(cleanup);

  it("reaches Clear search with the arrow keys and goes back to the field", async () => {
    const { user, menu, search } = await openPicker({
      checkedProfileId: "main",
      onSignInProfile: null,
    });
    await user.type(search, "zzz");
    expect(rowNames(menu)).toEqual([]);

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(
      within(menu).getByRole("menuitem", { name: "Clear search" }),
    );
    await user.keyboard("{Enter}");

    expect(rowNames(menu)).toContain("Main");
    expect(document.activeElement).toBe(search);
  });

  it("lists every profile on open, the checked one first, and puts each unusable one under its section", async () => {
    const { user, menu, select, manage } = await openPicker({
      checkedProfileId: "main",
      onSignInProfile: null,
    });
    const items = within(menu);
    expect(items.getAllByRole("menuitem")[0]).toBe(
      items.getByRole("menuitem", { name: "Main", current: true }),
    );
    expect(rowNames(menu)).toEqual([
      "Main",
      "Partial",
      "Full",
      "Expired",
      "Archived",
    ]);
    // The checked at-limit account and a family-scoped limit stay usable.
    for (const name of ["Main", "Partial"]) {
      expect(
        items.getByRole("menuitem", { name }).closest("[data-profile-section]"),
      ).toBeNull();
    }
    expect(rowNames(section(menu, "At limit"))).toEqual(["Full"]);
    expect(rowNames(section(menu, "Needs sign-in"))).toEqual(["Expired"]);
    expect(rowNames(section(menu, "Disabled"))).toEqual(["Archived"]);
    expect(
      section(menu, "Needs sign-in").getAttribute("data-profile-section"),
    ).toBe("Needs sign-in");
    // Nothing folds: the hints toggle is the only expandable item.
    expect(
      items
        .getAllByRole("menuitem", { expanded: false })
        .map((item) => item.getAttribute("aria-label")),
    ).toEqual(["Profile keyboard shortcuts"]);
    expect(items.queryByRole("button", { name: /^Sign in to / })).toBeNull();

    await user.click(items.getByRole("menuitem", { name: "Manage profiles" }));
    expect(manage).toHaveBeenCalledOnce();
    expect(select).not.toHaveBeenCalled();
  });

  it("filters the rows of every section, drops a section with no match, and says when nothing matches", async () => {
    const { user, menu, search } = await openPicker({
      checkedProfileId: "main",
      onSignInProfile: null,
    });
    expect(document.activeElement).toBe(search);

    await user.keyboard("r");
    expect(rowNames(menu)).toEqual(["Partial", "Expired", "Archived"]);
    expect(within(menu).queryByRole("group", { name: "At limit" })).toBeNull();
    expect(rowNames(section(menu, "Needs sign-in"))).toEqual(["Expired"]);
    expect(rowNames(section(menu, "Disabled"))).toEqual(["Archived"]);

    await user.clear(search);
    await user.keyboard("STUDIO");
    expect(rowNames(menu)).toEqual(["Archived"]);
    expect(rowNames(section(menu, "Disabled"))).toEqual(["Archived"]);
    expect(
      within(menu).queryByRole("group", { name: "Needs sign-in" }),
    ).toBeNull();

    await user.type(search, "x");
    expect(rowNames(menu)).toEqual([]);
    expect(within(menu).queryByRole("group", { name: "Disabled" })).toBeNull();
    expect(within(menu).getByText(/^No profiles match/)).toBeDefined();
  });

  it("keeps the original digit mapping through filtering and selects from search", async () => {
    const { user, search, select, menu } = await openPicker({
      checkedProfileId: "main",
      onSignInProfile: null,
    });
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

  it("selects a needs-sign-in row picked like any other", async () => {
    const signIn = vi.fn();
    const { user, menu, select } = await openPicker({
      checkedProfileId: "main",
      onSignInProfile: signIn,
    });
    await user.click(
      within(section(menu, "Needs sign-in")).getByRole("menuitem", {
        name: /^Expired/,
      }),
    );
    expect(select.mock.calls).toEqual([["expired"]]);
    expect(signIn).not.toHaveBeenCalled();
  });

  it("offers a sign-in on each needs-sign-in row that starts that account's sign-in without selecting it", async () => {
    const signIn = vi.fn();
    const { user, menu, select } = await openPicker({
      checkedProfileId: "main",
      onSignInProfile: signIn,
    });
    const buttons = within(menu).getAllByRole("button", {
      name: /^Sign in to /,
    });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toBe(
      within(section(menu, "Needs sign-in")).getByRole("button", {
        name: "Sign in to Expired",
      }),
    );

    await user.click(buttons[0]);
    expect(signIn.mock.calls).toEqual([["expired"]]);
    expect(select).not.toHaveBeenCalled();
  });

  it("offers no sign-in on a checked needs-sign-in profile, which stays in the main list", async () => {
    const { menu } = await openPicker({
      checkedProfileId: "expired",
      onSignInProfile: vi.fn(),
    });
    const checked = within(menu).getByRole("menuitem", {
      name: /^Expired/,
      current: true,
    });
    expect(checked.closest("[data-profile-section]")).toBeNull();
    expect(
      within(menu).queryByRole("group", { name: "Needs sign-in" }),
    ).toBeNull();
    expect(
      within(menu).queryByRole("button", { name: /^Sign in to / }),
    ).toBeNull();
  });

  it("moves between a needs-sign-in row and its sign-in with ArrowRight and ArrowLeft", async () => {
    const { user, menu, search } = await openPicker({
      checkedProfileId: "main",
      onSignInProfile: vi.fn(),
    });
    await user.type(search, "exp");
    const row = within(menu).getByRole("menuitem", { name: /^Expired/ });
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(row);

    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(
      within(menu).getByRole("button", { name: "Sign in to Expired" }),
    );
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(row);
  });

  it.each([
    ["ArrowDown", /^Archived/],
    ["ArrowUp", /^Full/],
  ] as const)(
    "moves on from a sign-in by %s to the neighbouring row, as from its row",
    async (key, nextRow) => {
      const { user, menu } = await openPicker({
        checkedProfileId: "main",
        onSignInProfile: vi.fn(),
      });
      // Starting on the button itself, so only its own handler moves focus.
      const signIn = within(menu).getByRole("button", {
        name: "Sign in to Expired",
      });
      act(() => {
        signIn.focus();
      });
      await user.keyboard(`{${key}}`);
      expect(document.activeElement).toBe(
        within(menu).getByRole("menuitem", { name: nextRow }),
      );
    },
  );

  it("never selects a disabled row, and names why in its tooltip", async () => {
    const { user, menu, search, select } = await openPicker({
      checkedProfileId: "main",
      onSignInProfile: null,
    });
    const row = within(section(menu, "Disabled")).getByRole("menuitem", {
      name: /^Archived/,
    });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    act(() => {
      row.focus();
    });
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      PROFILE_DISABLED_HINT,
    );

    await user.click(row);
    expect(select).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBe(menu);
    // Enter from search picks the first row that may be picked: none here.
    await user.type(search, "studio");
    await user.keyboard("{Enter}");
    expect(select).not.toHaveBeenCalled();
  });
});

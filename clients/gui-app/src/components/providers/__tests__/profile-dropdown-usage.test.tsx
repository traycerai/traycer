import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import type {
  ProfileDropdownUsageEntry,
  ProfileDropdownUsagePresentation,
} from "../profile-dropdown-usage";

import { TooltipProvider } from "@/components/ui/tooltip";
import { ProfileDropdownWithOpenHandle } from "../profile-dropdown";
import { resolveProfilePin } from "../provider-profile-model";

const NOW = Date.now();

function profile(
  profileId: string,
  kind: ProviderProfile["kind"],
  label: string,
): ProviderProfile {
  return {
    profileId,
    enabled: true,
    kind,
    authType: "oauth",
    label,
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
  };
}

const AMBIENT = profile("ambient", "ambient", "Terminal account");
const WORK = profile("work", "managed", "Work profile with a very long label");
const PROFILES = [AMBIENT, WORK];

function detailEntry(
  profileId: string | null,
  refresh: () => Promise<void>,
  fetchEligible: boolean,
): ProfileDropdownUsageEntry {
  return {
    profileId,
    fetchEligible,
    refreshStatus: "idle",
    refresh,
    ensureFresh: () => Promise.resolve(),
    projection: {
      kind: "detail",
      severity: "running_low",
      checkedAt: NOW,
      unavailableReason: null,
      compactWindow: {
        id: "primary",
        role: "primary",
        name: null,
        severity: "running_low",
        window: {
          usedPercent: 84,
          resetsAt: NOW + 60 * 60 * 1_000,
          durationMinutes: 300,
        },
      },
      windows: [
        {
          id: "primary",
          role: "primary",
          name: null,
          severity: "running_low",
          window: {
            usedPercent: 84,
            resetsAt: NOW + 60 * 60 * 1_000,
            durationMinutes: 300,
          },
        },
        {
          id: "secondary",
          role: "secondary",
          name: null,
          severity: "healthy",
          window: {
            usedPercent: 46,
            resetsAt: NOW + 3 * 24 * 60 * 60 * 1_000,
            durationMinutes: 10_080,
          },
        },
        {
          id: "extra:fable",
          role: "extra",
          name: "Fable",
          severity: "limited",
          window: {
            usedPercent: 100,
            resetsAt: NOW + 30 * 60 * 1_000,
            durationMinutes: 300,
          },
        },
      ],
    },
  };
}

function semanticEntry(
  refresh: () => Promise<void>,
  fetchEligible: boolean,
): ProfileDropdownUsageEntry {
  return {
    profileId: null,
    fetchEligible,
    refreshStatus: "idle",
    refresh,
    ensureFresh: () => Promise.resolve(),
    projection: {
      kind: "semantic_only",
      severity: "limited",
      compactWindow: null,
      windows: [],
      checkedAt: NOW,
      unavailableReason: null,
    },
  };
}

function renderDropdown(
  initialProfiles: ReadonlyArray<ProviderProfile>,
  usagePresentation: ProfileDropdownUsagePresentation | null,
  onSelectProfile: (profileId: string | null) => void,
) {
  const dropdown = (
    profiles: readonly ProviderProfile[],
    usage: ProfileDropdownUsagePresentation | null,
  ) => (
    <TooltipProvider>
      <ProfileDropdownWithOpenHandle
        openHandle={null}
        onManageProfiles={vi.fn()}
        onSignInProfile={null}
        unresolvedTriggerProfile={null}
        providerLabel="Codex"
        profiles={profiles}
        pin={resolveProfilePin(profiles, [], "work")}
        onSelectProfile={onSelectProfile}
        onCreateProfile={vi.fn()}
        createProfileDisabled={false}
        createProfileDisabledReason={undefined}
        shortcutHintForIndex={(index) => ({
          digit: String(index + 1),
          label: `Hint ${index + 1}`,
        })}
        profileEnablementPending={null}
        contentContainer={null}
        onCloseAutoFocus={null}
        usagePresentation={usage}
        eligibilityControls={null}
        admissionByProfileId={null}
        showTerminalBadge
        terminalComputerName={null}
        offersSignIns={false}
      />
    </TooltipProvider>
  );
  const { rerender } = render(dropdown(initialProfiles, usagePresentation));
  fireEvent.pointerDown(
    screen.getByRole("button", { name: /^Codex profile:/ }),
    { button: 0, ctrlKey: false },
  );
  return (
    next: readonly ProviderProfile[],
    usage: ProfileDropdownUsagePresentation | null,
  ) => rerender(dropdown(next, usage));
}

describe("ProfileDropdown picker usage opt-in", () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function mockRect(this: HTMLElement) {
        if (this.hasAttribute("data-profile-usage-sidecar")) {
          return new DOMRect(0, 0, 300, 240);
        }
        if (this.getAttribute("role") === "menuitem") {
          const top = this.getAttribute("aria-current") === "true" ? 160 : 120;
          return new DOMRect(120, top, 240, 32);
        }
        return new DOMRect(0, 0, 0, 0);
      },
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it("keeps the searchable picker when the host has no usage data", async () => {
    renderDropdown(PROFILES, null, vi.fn());
    await screen.findByRole("menuitem", {
      name: "Local sign-in on this computer",
    });
    expect(
      screen.getByRole("searchbox", { name: "Search profiles" }),
    ).toBeDefined();
    expect(screen.queryByTestId("profile-usage-bar-null")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("asks the computer for each account it can read, once, when the list opens", async () => {
    const readAmbient = vi.fn(() => Promise.resolve());
    const readWork = vi.fn(() => Promise.resolve());
    const refresh = vi.fn(() => Promise.resolve());
    const usage = (isHostReady: boolean): ProfileDropdownUsagePresentation => ({
      isHostReady,
      entries: new Map([
        [null, { ...semanticEntry(refresh, false), ensureFresh: readAmbient }],
        [
          "work",
          { ...detailEntry("work", refresh, true), ensureFresh: readWork },
        ],
      ]),
    });

    const update = renderDropdown(PROFILES, usage(false), vi.fn());
    await screen.findByTestId("profile-usage-bar-work");
    expect(readWork).not.toHaveBeenCalled();

    update(PROFILES, usage(true));
    update(PROFILES, usage(true));

    expect(readWork).toHaveBeenCalledTimes(1);
    expect(readAmbient).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("opens usage details only when a compact row is focused or hovered", async () => {
    const usagePresentation = {
      isHostReady: true,
      entries: new Map([
        [
          null,
          semanticEntry(
            vi.fn(() => Promise.resolve()),
            true,
          ),
        ],
        [
          "work",
          detailEntry(
            "work",
            vi.fn(() => Promise.resolve()),
            true,
          ),
        ],
      ]),
    } satisfies ProfileDropdownUsagePresentation;
    renderDropdown(PROFILES, usagePresentation, vi.fn());

    const selected = await screen.findByRole("menuitem", {
      name: "Work profile with a very long label, Signed in, Selected, Running low",
    });
    expect(selected.getAttribute("aria-keyshortcuts")).toBe("R");
    expect(selected.textContent).toBe(WORK.label);
    expect(screen.getByTestId("profile-usage-bar-work").textContent).toBe("");
    expect(
      screen
        .getByTestId("profile-usage-bar-work")
        .firstElementChild?.getAttribute("style"),
    ).toContain("84%");
    expect(screen.getByTestId("profile-usage-bar-null").children.length).toBe(
      0,
    );

    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.focus(selected);
    const sidecar = await screen.findByRole("complementary", {
      name: "Usage details for Work profile with a very long label",
    });
    await waitFor(() => expect(sidecar.dataset.visible).toBe("true"));
    expect(sidecar.dataset.side).toBe("right");
    expect(sidecar.textContent).toContain("Current session");
    expect(sidecar.textContent).toContain("Weekly");
    expect(sidecar.textContent).toContain("Fable · Current session");
  });

  it("names a revoking row by its disconnect status ahead of the sign-in probe, beside the selection and usage words", async () => {
    const usagePresentation = {
      isHostReady: true,
      entries: new Map([
        [
          null,
          semanticEntry(
            vi.fn(() => Promise.resolve()),
            true,
          ),
        ],
        [
          "work",
          detailEntry(
            "work",
            vi.fn(() => Promise.resolve()),
            true,
          ),
        ],
      ]),
    } satisfies ProfileDropdownUsagePresentation;
    renderDropdown(
      [
        AMBIENT,
        {
          ...WORK,
          presence: { kind: "revoking", cause: "signed-out-by-person" },
        },
      ],
      usagePresentation,
      vi.fn(),
    );

    const revoking = await screen.findByRole("menuitem", {
      name: /Work profile with a very long label/,
    });
    const name = revoking.getAttribute("aria-label");
    expect(name).toContain("Disconnecting: signed out.");
    expect(name).not.toContain("Signed in");
    expect(name).toContain("Selected");
    expect(name).toContain("Running low");
  });

  it("follows pointer and keyboard preview without selecting", async () => {
    const onSelect = vi.fn();
    const usagePresentation = {
      isHostReady: true,
      entries: new Map([
        [
          null,
          semanticEntry(
            vi.fn(() => Promise.resolve()),
            true,
          ),
        ],
        [
          "work",
          detailEntry(
            "work",
            vi.fn(() => Promise.resolve()),
            true,
          ),
        ],
      ]),
    } satisfies ProfileDropdownUsagePresentation;
    renderDropdown(PROFILES, usagePresentation, onSelect);
    const ambient = await screen.findByRole("menuitem", {
      name: "Local sign-in on this computer, Signed in, Not selected, Limited",
    });

    fireEvent.pointerMove(ambient);
    expect(
      await screen.findByRole("complementary", {
        name: "Usage details for Local sign-in",
      }),
    ).toBeDefined();
    expect(onSelect).not.toHaveBeenCalled();

    const work = screen.getByRole("menuitem", {
      name: "Work profile with a very long label, Signed in, Selected, Running low",
    });
    fireEvent.focus(work);
    expect(
      await screen.findByRole("complementary", {
        name: "Usage details for Work profile with a very long label",
      }),
    ).toBeDefined();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("keeps usage on a mounted row and clears it when that row moves into the At limit section", async () => {
    const refresh = vi.fn(() => Promise.resolve());
    const usage: ProfileDropdownUsagePresentation = {
      isHostReady: true,
      entries: new Map([[null, semanticEntry(refresh, true)]]),
    };
    const update = renderDropdown(PROFILES, usage, vi.fn());
    fireEvent.pointerMove(
      await screen.findByRole("menuitem", {
        name: /Local sign-in on this computer/,
      }),
    );
    const card = await screen.findByRole("complementary");
    update(
      [
        {
          ...AMBIENT,
          rateLimitStatus: "hard_limit",
          rateLimitLimitedScopes: [
            { family: "Gemini", severity: "hard_limit" },
          ],
        },
        WORK,
      ],
      usage,
    );
    expect(screen.getByRole("complementary")).toBe(card);

    update([{ ...AMBIENT, rateLimitStatus: "hard_limit" }, WORK], usage);
    expect(
      within(screen.getByRole("group", { name: "At limit" })).getByRole(
        "menuitem",
        { name: /Local sign-in on this computer/ },
      ),
    ).toBeDefined();
    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "r" });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("draws no usage bar on a row under Needs sign-in, and draws it once the account is usable", async () => {
    const expired = profile("expired", "managed", "Expired");
    const signedOut: ProviderProfile = {
      ...expired,
      auth: { ...expired.auth, status: "unauthenticated" },
    };
    const usage: ProfileDropdownUsagePresentation = {
      isHostReady: true,
      entries: new Map([
        [
          "expired",
          detailEntry(
            "expired",
            vi.fn(() => Promise.resolve()),
            true,
          ),
        ],
      ]),
    };
    const update = renderDropdown([AMBIENT, WORK, signedOut], usage, vi.fn());
    const section = await screen.findByRole("group", {
      name: "Needs sign-in",
    });
    expect(
      within(section).getByRole("menuitem", { name: /^Expired/ }),
    ).toBeDefined();
    expect(screen.queryByTestId("profile-usage-bar-expired")).toBeNull();

    update([AMBIENT, WORK, expired], usage);
    expect(screen.queryByRole("group", { name: "Needs sign-in" })).toBeNull();
    expect(screen.getByTestId("profile-usage-bar-expired")).toBeDefined();
  });

  it("refreshes exactly the previewed profile by pointer or R without selecting", async () => {
    const onSelect = vi.fn();
    const refreshAmbient = vi.fn(() => Promise.resolve());
    const refreshWork = vi.fn(() => Promise.resolve());
    const usagePresentation = {
      isHostReady: true,
      entries: new Map([
        [null, semanticEntry(refreshAmbient, true)],
        ["work", detailEntry("work", refreshWork, true)],
      ]),
    } satisfies ProfileDropdownUsagePresentation;
    renderDropdown(PROFILES, usagePresentation, onSelect);
    fireEvent.focus(
      await screen.findByRole("menuitem", { name: /Work profile/ }),
    );
    await screen.findByRole("complementary", {
      name: "Usage details for Work profile with a very long label",
    });

    fireEvent.keyDown(screen.getByRole("menu"), { key: "r" });
    expect(refreshWork).toHaveBeenCalledTimes(1);
    expect(refreshAmbient).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();

    const ambient = screen.getByRole("menuitem", {
      name: "Local sign-in on this computer, Signed in, Not selected, Limited",
    });
    fireEvent.pointerMove(ambient);
    const refreshButton = await screen.findByRole("button", {
      name: "Refresh usage for Local sign-in",
    });
    fireEvent.pointerDown(refreshButton);
    fireEvent.click(refreshButton);
    expect(refreshAmbient).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    expect(
      screen.getByRole("complementary", {
        name: "Usage details for Local sign-in",
      }),
    ).toBeDefined();
  });

  it("does not advertise the refresh shortcut for ineligible usage rows", async () => {
    const usagePresentation = {
      isHostReady: true,
      entries: new Map([
        [
          null,
          semanticEntry(
            vi.fn(() => Promise.resolve()),
            false,
          ),
        ],
        [
          "work",
          detailEntry(
            "work",
            vi.fn(() => Promise.resolve()),
            false,
          ),
        ],
      ]),
    } satisfies ProfileDropdownUsagePresentation;
    renderDropdown(PROFILES, usagePresentation, vi.fn());

    const ambient = await screen.findByRole("menuitem", {
      name: /Local sign-in on this computer/,
    });
    const work = screen.getByRole("menuitem", { name: /Work profile/ });
    expect(ambient.getAttribute("aria-keyshortcuts")).toBeNull();
    expect(work.getAttribute("aria-keyshortcuts")).toBeNull();
  });
});

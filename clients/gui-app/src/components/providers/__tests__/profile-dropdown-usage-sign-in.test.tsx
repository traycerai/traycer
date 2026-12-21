import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { profile as profileFixture } from "@/components/chat/composer/__tests__/profile-rate-limit-fixtures";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProfileDropdownWithOpenHandle } from "../profile-dropdown";
import type {
  ProfileDropdownUsageEntry,
  ProfileDropdownUsagePresentation,
} from "../profile-dropdown-usage";
import { resolveProfilePin } from "../provider-profile-model";

const AMBIENT: ProviderProfile = {
  ...profileFixture({
    profileId: "ambient",
    kind: "ambient",
    label: "Terminal account",
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    authenticated: true,
  }),
};
const WORK: ProviderProfile = {
  ...profileFixture({
    profileId: "work",
    kind: "managed",
    label: "Work",
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    authenticated: true,
  }),
};
const SIGN_IN_NAME = "Sign in to see usage for Work";

function signedOutEntry(
  onSignIn: (() => void) | undefined,
): ProfileDropdownUsageEntry {
  return {
    profileId: "work",
    fetchEligible: false,
    refreshStatus: "idle",
    refresh: () => Promise.resolve(),
    ensureFresh: () => Promise.resolve(),
    requiresSignIn: true,
    onSignIn,
    projection: {
      kind: "unavailable",
      severity: "unknown",
      reason: "not_signed_in",
      chatCredential: null,
      compactWindow: null,
      windows: [],
      checkedAt: null,
    },
  };
}

function renderDropdown(input: {
  readonly onSignIn: (() => void) | undefined;
  readonly isHostReady: boolean;
  readonly onSelectProfile: (profileId: string | null) => void;
}) {
  const usagePresentation: ProfileDropdownUsagePresentation = {
    isHostReady: input.isHostReady,
    entries: new Map([["work", signedOutEntry(input.onSignIn)]]),
  };
  const profiles = [AMBIENT, WORK];
  return render(
    <TooltipProvider>
      <ProfileDropdownWithOpenHandle
        openHandle={null}
        onManageProfiles={vi.fn()}
        onSignInProfile={null}
        providerLabel="Antigravity"
        profiles={profiles}
        pin={resolveProfilePin(profiles, [], null)}
        unresolvedTriggerProfile={null}
        onSelectProfile={input.onSelectProfile}
        onCreateProfile={null}
        createProfileDisabled={false}
        createProfileDisabledReason={undefined}
        shortcutHintForIndex={() => null}
        profileEnablementPending={null}
        contentContainer={null}
        onCloseAutoFocus={null}
        usagePresentation={usagePresentation}
        eligibilityControls={null}
        admissionByProfileId={null}
        showTerminalBadge={false}
        terminalComputerName={null}
        offersSignIns={false}
      />
    </TooltipProvider>,
  );
}

/** A window too narrow for the sidecar to sit beside the menu. */
function squeezeViewport(): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 240,
  });
}

describe("ProfileDropdown Antigravity usage sign-in", () => {
  const originalWidth = window.innerWidth;

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: originalWidth,
    });
  });

  it("reaches the sign-in action by keyboard right after its profile row, even when the sidecar cannot fit", async () => {
    squeezeViewport();
    const onSignIn = vi.fn();
    const onSelectProfile = vi.fn();
    const user = userEvent.setup();
    renderDropdown({ onSignIn, isHostReady: true, onSelectProfile });

    screen.getByRole("button", { name: /Antigravity/ }).focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    const names = items.map((item) => item.getAttribute("aria-label") ?? "");
    const workIndex = names.findIndex((name) => name.startsWith("Work"));
    expect(workIndex).toBeGreaterThanOrEqual(0);
    expect(names[workIndex + 1]).toBe(SIGN_IN_NAME);

    // Arrow from the Work row to the action, and Enter runs only the action.
    items[workIndex].focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(items[workIndex + 1]);
    await user.keyboard("{Enter}");
    expect(onSignIn).toHaveBeenCalledTimes(1);
    expect(onSelectProfile).not.toHaveBeenCalled();
  });

  it("keeps Enter on the profile row selecting the profile", async () => {
    const onSignIn = vi.fn();
    const onSelectProfile = vi.fn();
    const user = userEvent.setup();
    renderDropdown({ onSignIn, isHostReady: true, onSelectProfile });

    await user.click(screen.getByRole("button", { name: /Antigravity/ }));
    const row = await screen.findByRole("menuitem", { name: /^Work/ });
    row.focus();
    await user.keyboard("{Enter}");

    expect(onSelectProfile).toHaveBeenCalledWith("work");
    expect(onSignIn).not.toHaveBeenCalled();
  });

  it("runs the action on a pointer click", async () => {
    const onSignIn = vi.fn();
    const user = userEvent.setup();
    renderDropdown({
      onSignIn,
      isHostReady: true,
      onSelectProfile: () => undefined,
    });

    await user.click(screen.getByRole("button", { name: /Antigravity/ }));
    await user.click(
      await screen.findByRole("menuitem", { name: SIGN_IN_NAME }),
    );

    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the run host is unavailable", true, false],
    ["no sign-in action exists", false, true],
  ] as const)(
    "draws the action disabled when %s",
    async (_name, hasCallback, hostReady) => {
      const onSignIn = vi.fn();
      const user = userEvent.setup();
      renderDropdown({
        onSignIn: hasCallback ? onSignIn : undefined,
        isHostReady: hostReady,
        onSelectProfile: () => undefined,
      });

      await user.click(screen.getByRole("button", { name: /Antigravity/ }));
      const action = await screen.findByRole("menuitem", {
        name: SIGN_IN_NAME,
      });
      expect(action.hasAttribute("data-disabled")).toBe(true);
      await user.click(action);
      expect(onSignIn).not.toHaveBeenCalled();
    },
  );
});

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProfileDropdownUsageEntry } from "@/components/providers/profile-dropdown-usage";
import { profileCommitId } from "@/components/providers/provider-profile-model";
import { TooltipProvider } from "@/components/ui/tooltip";

const usage = vi.hoisted(() => ({
  isHostReady: true,
  entries: new Map() as Map<string | null, ProfileDropdownUsageEntry>,
}));

vi.mock("@/hooks/rate-limits/use-profile-usage-presentation", () => ({
  useProfileUsagePresentation: () => ({
    isHostReady: usage.isHostReady,
    entries: usage.entries,
  }),
}));

import { ProfileRateLimitSwitchBanner } from "../profile-rate-limit-switch-banner";
import type { ProfileRateLimitDestination } from "../use-profile-rate-limit-switch-prompt";
import { profile } from "./profile-rate-limit-fixtures";

const CURRENT = profile({
  profileId: "limited",
  kind: "managed",
  label: "Limited",
  rateLimitStatus: "hard_limit",
  rateLimitLimitedScopes: null,
  authenticated: true,
});
const WORK = profile({
  profileId: "work",
  kind: "managed",
  label: "Work",
  rateLimitStatus: "unknown",
  rateLimitLimitedScopes: null,
  authenticated: true,
});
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

function renderBanner(onSwitchProfile: (profileId: string | null) => void) {
  const destination: ProfileRateLimitDestination = {
    profile: WORK,
    profileId: profileCommitId(WORK),
    selectable: true,
  };
  return render(
    <TooltipProvider delayDuration={0}>
      <ProfileRateLimitSwitchBanner
        harnessId="antigravity"
        providerId="antigravity"
        severity="hard_limit"
        limitedFamilies={[]}
        current={CURRENT}
        profiles={[CURRENT, WORK]}
        destinations={[destination]}
        primaryTarget={destination}
        probeTarget={null}
        runTargetHostId={null}
        onSwitchProfile={onSwitchProfile}
        affectedChatCount={1}
        onSwitchProfileForTask={() => undefined}
        onDismiss={() => undefined}
      />
    </TooltipProvider>,
  );
}

describe("ProfileRateLimitSwitchBanner Antigravity usage sign-in", () => {
  const originalWidth = window.innerWidth;

  beforeEach(() => {
    usage.isHostReady = true;
    usage.entries = new Map();
  });
  afterEach(() => {
    cleanup();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: originalWidth,
    });
  });

  it("reaches the sign-in action by keyboard right after its profile row, even when the sidecar cannot fit", async () => {
    // A window too narrow for the sidecar to sit beside the menu.
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 240,
    });
    const onSignIn = vi.fn();
    const onSwitchProfile = vi.fn();
    usage.entries.set("work", signedOutEntry(onSignIn));
    const user = userEvent.setup();
    renderBanner(onSwitchProfile);

    screen.getByRole("button", { name: "Choose another profile" }).focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    const names = items.map((item) => item.getAttribute("aria-label") ?? "");
    const workIndex = names.findIndex((name) => name.startsWith("Work"));
    expect(workIndex).toBeGreaterThanOrEqual(0);
    expect(names[workIndex + 1]).toBe(SIGN_IN_NAME);

    items[workIndex].focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(items[workIndex + 1]);
    await user.keyboard("{Enter}");
    expect(onSignIn).toHaveBeenCalledTimes(1);
    expect(onSwitchProfile).not.toHaveBeenCalled();
  });

  it("keeps Enter on the profile row switching to it", async () => {
    const onSignIn = vi.fn();
    const onSwitchProfile = vi.fn();
    usage.entries.set("work", signedOutEntry(onSignIn));
    const user = userEvent.setup();
    renderBanner(onSwitchProfile);

    await user.click(
      screen.getByRole("button", { name: "Choose another profile" }),
    );
    const row = await screen.findByRole("menuitem", { name: /^Work/ });
    row.focus();
    await user.keyboard("{Enter}");

    expect(onSwitchProfile).toHaveBeenCalledWith("work");
    expect(onSignIn).not.toHaveBeenCalled();
  });

  it("runs the action on a pointer click", async () => {
    const onSignIn = vi.fn();
    usage.entries.set("work", signedOutEntry(onSignIn));
    const user = userEvent.setup();
    renderBanner(() => undefined);

    await user.click(
      screen.getByRole("button", { name: "Choose another profile" }),
    );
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
      usage.isHostReady = hostReady;
      usage.entries.set(
        "work",
        signedOutEntry(hasCallback ? onSignIn : undefined),
      );
      const user = userEvent.setup();
      renderBanner(() => undefined);

      await user.click(
        screen.getByRole("button", { name: "Choose another profile" }),
      );
      const action = await screen.findByRole("menuitem", {
        name: SIGN_IN_NAME,
      });
      expect(action.hasAttribute("data-disabled")).toBe(true);
      await user.click(action);
      expect(onSignIn).not.toHaveBeenCalled();
    },
  );
});

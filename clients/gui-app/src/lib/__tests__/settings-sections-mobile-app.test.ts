/**
 * The offered list differs from the table in BOTH directions, and the table
 * keeps every id either way, because ids resolve routes, remembered tab paths
 * and titles.
 *
 * Sections the installed mobile app does not offer, for different reasons:
 * Keybindings because chord capture reads `keydown` on `window` and a touch
 * shell can never commit one, Link mobile app because the panel is the DISPLAY
 * end of a pairing whose scanner end is the mobile app itself, Invite a friend
 * because it offers credits for a payment, and Application Diagnostics because
 * every control needs a desktop bridge. Unlike the others, the diagnostics
 * route does not redirect: the panel says so itself.
 *
 * No section is offered by the installed mobile app alone. App Store review
 * guideline 5.1.1(v) is met by Profile and sign-in, which every build offers
 * and which ends in account deletion.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setMobileApp } from "@/lib/mobile-app";
import {
  RETIRED_SECTION_REPLACEMENTS,
  SETTINGS_SECTIONS,
  isSettingsSectionVisible,
  shownSettingsSection,
  visibleSettingsSections,
  type SettingsSectionId,
} from "@/lib/settings-sections";

/** Sections no build offers, whose ids still resolve remembered paths. */
const RETIRED: ReadonlyArray<SettingsSectionId> = [
  "machine-setup",
  "agent-definitions",
  "browser-agent-access",
  "notifications",
  "diagnostics",
  "layout",
  "delete-account",
];

const soundtrackOfferedMock = vi.hoisted(() => ({ value: true }));

vi.mock("@/lib/soundtrack/manifest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soundtrack/manifest")>()),
  soundtrackOffered: () => soundtrackOfferedMock.value,
}));

afterEach(() => {
  setMobileApp(false);
});

beforeEach(() => {
  soundtrackOfferedMock.value = true;
});

describe("visibleSettingsSections", () => {
  it("offers every section but the retired ones on other builds", () => {
    setMobileApp(false);
    const ids = visibleSettingsSections().map((section) => section.id);
    expect(ids).toEqual(
      SETTINGS_SECTIONS.map((section) => section.id).filter(
        (id) => !RETIRED.includes(id),
      ),
    );
    expect(isSettingsSectionVisible("keybindings")).toBe(true);
    expect(isSettingsSectionVisible("link-phone")).toBe(true);
  });

  it("offers Sounds on desktop only where the soundtrack is offered", () => {
    setMobileApp(false);
    soundtrackOfferedMock.value = false;
    expect(
      visibleSettingsSections().map((section) => section.id),
    ).not.toContain("app-notifications");
    expect(isSettingsSectionVisible("app-notifications")).toBe(false);
    expect(RETIRED_SECTION_REPLACEMENTS["app-notifications"]).toBe("alerts");

    soundtrackOfferedMock.value = true;
    expect(visibleSettingsSections().map((section) => section.id)).toContain(
      "app-notifications",
    );
    expect(isSettingsSectionVisible("app-notifications")).toBe(true);
  });

  it("never offers Sounds in the installed mobile app, whatever the soundtrack", () => {
    setMobileApp(true);
    soundtrackOfferedMock.value = true;
    expect(
      visibleSettingsSections().map((section) => section.id),
    ).not.toContain("app-notifications");
    expect(isSettingsSectionVisible("app-notifications")).toBe(false);
  });

  // Identity, not just equality: consumers memoize on this list and compare it
  // by reference, so each list is resolved once at module load.
  it("returns one stable list per build", () => {
    setMobileApp(false);
    expect(visibleSettingsSections()).toBe(visibleSettingsSections());
    setMobileApp(true);
    expect(visibleSettingsSections()).toBe(visibleSettingsSections());
  });

  it("omits keybindings in the installed mobile app", () => {
    setMobileApp(true);
    const ids = visibleSettingsSections().map((section) => section.id);
    expect(ids).not.toContain("keybindings");
    expect(isSettingsSectionVisible("keybindings")).toBe(false);
  });

  it.each(["link-phone", "invite-friend"] as const)(
    "omits %s in the installed mobile app",
    (section) => {
      setMobileApp(true);
      const ids = visibleSettingsSections().map((entry) => entry.id);
      expect(ids).not.toContain(section);
      expect(isSettingsSectionVisible(section)).toBe(false);
    },
  );

  it("omits app-diagnostics in the installed mobile app and keeps it on desktop", () => {
    setMobileApp(true);
    expect(
      visibleSettingsSections().map((section) => section.id),
    ).not.toContain("app-diagnostics");
    expect(isSettingsSectionVisible("app-diagnostics")).toBe(false);
    expect(SETTINGS_SECTIONS.map((section) => section.id)).toContain(
      "app-diagnostics",
    );

    setMobileApp(false);
    expect(isSettingsSectionVisible("app-diagnostics")).toBe(true);
    expect(visibleSettingsSections().map((section) => section.id)).toContain(
      "app-diagnostics",
    );
  });

  it.each([false, true])(
    "leads the Account group with profile, which delete-account shows (mobile %s)",
    (mobile) => {
      setMobileApp(mobile);
      const account = visibleSettingsSections().filter(
        (section) => section.group === "account",
      );
      expect(account[0]?.id).toBe("profile");
      expect(shownSettingsSection("delete-account")).toBe("profile");
    },
  );

  it("drops nothing else in the installed mobile app", () => {
    setMobileApp(true);
    const ids = visibleSettingsSections().map((section) => section.id);
    const expected = SETTINGS_SECTIONS.map((section) => section.id).filter(
      (id) =>
        id !== "keybindings" &&
        id !== "link-phone" &&
        id !== "invite-friend" &&
        id !== "app-diagnostics" &&
        id !== "app-notifications" &&
        !RETIRED.includes(id),
    );
    expect(ids).toEqual(expected);
  });

  it("keeps every section in the resolver table so its id still resolves", () => {
    const ids = SETTINGS_SECTIONS.map((section) => section.id);
    setMobileApp(true);
    expect(ids).toContain("keybindings");
    expect(ids).toContain("link-phone");
    expect(ids).toContain("app-diagnostics");
  });

  it.each(RETIRED)(
    "keeps %s out of navigation on every build while its id still resolves",
    (retired) => {
      for (const mobile of [false, true]) {
        setMobileApp(mobile);
        const ids = visibleSettingsSections().map((section) => section.id);
        expect(ids).not.toContain(retired);
        expect(isSettingsSectionVisible(retired)).toBe(false);
      }
      expect(SETTINGS_SECTIONS.map((section) => section.id)).toContain(retired);
    },
  );
});

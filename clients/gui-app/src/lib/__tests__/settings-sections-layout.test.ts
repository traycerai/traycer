// Use the leader-digit dispatcher's visible sections. Vitest runs a dev
// build, so the list includes both proof pages after Environment.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setMobileApp } from "@/lib/mobile-app";
import {
  shownSettingsSection,
  visibleSettingsSections,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import {
  SINGLE_DIGIT_LEADER_INDEX_LIMIT,
  singleDigitLeaderDigitFor,
} from "@/providers/keybinding-context";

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

describe("Appearance placement and digit reassignment", () => {
  it.each([false, true])(
    "retires layout and resolves it to appearance (mobile %s)",
    (mobile) => {
      setMobileApp(mobile);
      const ids = visibleSettingsSections().map((section) => section.id);
      expect(ids).not.toContain("layout");
      expect(ids).toContain("appearance");
      expect(shownSettingsSection("layout")).toBe("appearance");
    },
  );

  it("files Alerts straight after Sounds in the Application group", () => {
    setMobileApp(false);
    const sections = visibleSettingsSections();
    const ids = sections.map((section) => section.id);
    expect(ids.indexOf("alerts")).toBe(ids.indexOf("app-notifications") + 1);
    expect(sections.find((section) => section.id === "alerts")?.group).toBe(
      "app",
    );
  });

  it("gives Diagnostics 8, Sessions 9 and Link mobile app 0 without Sounds", () => {
    setMobileApp(false);
    soundtrackOfferedMock.value = false;
    const sections = visibleSettingsSections();
    const ids = sections.map((section) => section.id);
    expect(ids).not.toContain("app-notifications");
    const digitOf = (id: SettingsSectionId): string | null =>
      singleDigitLeaderDigitFor(ids.indexOf(id));
    expect(digitOf("alerts")).toBe("6");
    expect(digitOf("keybindings")).toBe("7");
    expect(digitOf("app-diagnostics")).toBe("8");
    expect(digitOf("devices")).toBe("9");
    expect(digitOf("link-phone")).toBe("0");
    expect(sections.find((section) => section.id === "alerts")?.group).toBe(
      "app",
    );
  });

  it("gives Sessions digit 0, and no digit to the sections after the first ten", () => {
    setMobileApp(false);
    const sections = visibleSettingsSections();
    const devicesIndex = sections.findIndex(
      (section) => section.id === "devices",
    );
    expect(devicesIndex).toBe(SINGLE_DIGIT_LEADER_INDEX_LIMIT - 1);
    expect(singleDigitLeaderDigitFor(devicesIndex)).toBe("0");
    const providersIndex = sections.findIndex(
      (section) => section.id === "providers",
    );
    // Three desktop Account pages, Environments, Billing, Usage, Hosts and
    // Worktrees sit ahead of Providers.
    expect(providersIndex).toBe(17);
    for (const id of [
      "link-phone",
      "invite-friend",
      "environments",
      "host",
      "worktrees",
      "providers",
      "mcp-servers",
      "skills",
      "fallback",
      "shell",
      "agents",
      "secrets",
      "usage",
      "credits",
      "permissions",
      "sandboxes",
      "storage",
      "members",
    ]) {
      const index = sections.findIndex((section) => section.id === id);
      expect(index, id).toBeGreaterThanOrEqual(SINGLE_DIGIT_LEADER_INDEX_LIMIT);
    }
  });

  it("lists the Environment pages in their order, with the retired pages gone", () => {
    setMobileApp(false);
    const environment = visibleSettingsSections().filter(
      (section) => section.group === "personal",
    );
    expect(environment.map((section) => section.label)).toEqual([
      "Environments",
      "Billing",
      "Usage",
      "Hosts",
      "Worktrees",
      "Providers",
      "Connectors",
      "Skills",
      "Permissions",
      "Message review",
      "Agents",
      "Model routing",
      "Variables & shells",
      "Secrets",
      "Sandboxes",
      "Storage",
      "Members",
    ]);
  });

  it("keeps each group contiguous, so the sidebar draws one heading per group", () => {
    setMobileApp(false);
    // The dev-only proof pages are Application-group entries filed after
    // Environment; the production list never has them.
    const production = visibleSettingsSections()
      .filter((section) => !section.id.startsWith("dev-"))
      .map((section) => section.group);
    const runs = production.filter((group, i) => group !== production[i - 1]);
    expect(new Set(runs).size).toBe(runs.length);
  });

  it("places Skills straight after Connectors in Environment", () => {
    setMobileApp(false);
    const sections = visibleSettingsSections();
    const ids = sections.map((section) => section.id);
    expect(ids.indexOf("skills")).toBe(ids.indexOf("mcp-servers") + 1);
    expect(sections.find((section) => section.id === "skills")?.group).toBe(
      "personal",
    );
  });

  it("places Billing straight after Environments in Environment", () => {
    setMobileApp(false);
    const sections = visibleSettingsSections();
    const ids = sections.map((section) => section.id);
    expect(ids.indexOf("credits")).toBe(ids.indexOf("environments") + 1);
    expect(sections.find((section) => section.id === "credits")).toMatchObject({
      label: "Billing",
      group: "personal",
    });
    expect(
      sections.find((section) => section.id === "permissions")?.group,
    ).toBe("personal");
  });

  it("places Usage straight after Billing, under Personal", () => {
    setMobileApp(false);
    const sections = visibleSettingsSections();
    const ids = sections.map((section) => section.id);
    expect(ids.indexOf("usage")).toBe(ids.indexOf("credits") + 1);
    expect(sections.find((section) => section.id === "usage")).toMatchObject({
      label: "Usage",
      group: "personal",
    });
  });

  it("places Invite a friend straight after Link mobile app, in Account", () => {
    setMobileApp(false);
    const sections = visibleSettingsSections();
    const ids = sections.map((section) => section.id);
    expect(ids.indexOf("invite-friend")).toBe(ids.indexOf("link-phone") + 1);
    expect(
      sections.find((section) => section.id === "invite-friend"),
    ).toMatchObject({ label: "Invite a friend", group: "account" });
  });

  it("places Hosts at index 15, immediately after Usage", () => {
    setMobileApp(false);
    const sections = visibleSettingsSections();
    const hostIndex = sections.findIndex((section) => section.id === "host");
    expect(hostIndex).toBe(15);
    expect(sections[hostIndex - 1]?.id).toBe("usage");
    expect(sections[hostIndex + 1]?.id).toBe("worktrees");
    expect(sections[hostIndex + 2]?.id).toBe("providers");
  });

  it("no longer offers Notifications, and moves no leader digit by it", () => {
    for (const mobile of [false, true]) {
      setMobileApp(mobile);
      expect(
        visibleSettingsSections().map((section) => section.id),
      ).not.toContain("notifications");
    }
    setMobileApp(false);
    const ids = visibleSettingsSections().map((section) => section.id);
    expect(ids.slice(0, SINGLE_DIGIT_LEADER_INDEX_LIMIT)).toEqual([
      "getting-started",
      "general",
      "appearance",
      "browser",
      "opening-behavior",
      "app-notifications",
      "alerts",
      "keybindings",
      "app-diagnostics",
      "devices",
    ]);
  });

  it("keeps the first ten sections within the single-digit range", () => {
    setMobileApp(false);
    const sections = visibleSettingsSections();
    expect(sections[0]?.id).toBe("getting-started");
    expect(singleDigitLeaderDigitFor(0)).toBe("1");
    expect(sections[SINGLE_DIGIT_LEADER_INDEX_LIMIT - 1]?.id).toBe("devices");
    const hostIndex = sections.findIndex((section) => section.id === "host");
    expect(hostIndex).toBeGreaterThanOrEqual(SINGLE_DIGIT_LEADER_INDEX_LIMIT);
    for (let index = 0; index < SINGLE_DIGIT_LEADER_INDEX_LIMIT; index += 1) {
      expect(singleDigitLeaderDigitFor(index)).toMatch(/^[0-9]$/);
    }
  });
});

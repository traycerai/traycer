import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { setMobileApp, setPhoneLayoutOnly } from "@/lib/mobile-app";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { createAccountReads } from "../accountReads";
import {
  findSettings,
  sectionGroups,
  sectionId,
  sectionLabel,
} from "../sections";

vi.mock("../../../native/iap", () => ({
  readIapKey: null,
  iapProxyToken: async () => null,
}));

const personal: EnvironmentPick = { kind: "personal" };
const team: EnvironmentPick = { kind: "team", environmentId: "team-1" };
const local: EnvironmentPick = {
  kind: "local",
  hostId: "host-1",
  hostName: "Studio",
};

function labels(
  pick: EnvironmentPick,
  canReviewMessages: boolean,
  guideComplete: boolean,
) {
  return sectionGroups(pick, canReviewMessages, guideComplete).map(
    (group) => [group.label, group.rows.map((row) => row.label)] as const,
  );
}

beforeAll(() => {
  setMobileApp(true);
  setPhoneLayoutOnly(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("lists an admin's team sections in the phone app's order", () => {
  expect(labels(team, true, false)).toEqual([
    ["Guide", ["Getting started"]],
    [
      "Application",
      [
        "General",
        "Customization",
        "Browser",
        "Opening behavior",
        "Alerts",
        "Diagnostics",
      ],
    ],
    ["Account", ["Sessions", "Usage", "Credits", "Delete account"]],
    [
      "Environment",
      [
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
      ],
    ],
  ]);
});

it("drops the finished guide and a team's sections from Personal", () => {
  const groups = labels(personal, false, true);
  expect(groups.map(([label]) => label)).toEqual([
    "Application",
    "Account",
    "Environment",
  ]);
  const environment = groups[2]?.[1];
  expect(environment).not.toContain("Members");
  expect(environment).not.toContain("Message review");
});

it("shows one Host, and no cloud sections, for a Local computer", () => {
  const environment = labels(local, true, true)[2]?.[1];
  expect(environment?.[0]).toBe("Host");
  expect(environment).not.toContain("Sandboxes");
  expect(environment).not.toContain("Storage");
});

it("finds a setting inside its page, and Members only for a team", () => {
  expect(
    findSettings("wallpaper", null, personal, false).map(({ entry }) => [
      entry.section,
      entry.anchor,
    ]),
  ).toContainEqual(["appearance", "appearance-wallpaper"]);
  const membersFor = (pick: EnvironmentPick) =>
    findSettings("members", null, pick, false).some(
      ({ entry }) => entry.section === "members",
    );
  expect(membersFor(personal)).toBe(false);
  expect(membersFor(team)).toBe(true);
});

it("names Diagnostics and finds it, which the reference phone app hides", () => {
  expect(sectionLabel("app-diagnostics", personal)).toBe("Diagnostics");
  expect(
    findSettings("diagnostics", null, personal, false)[0]?.entry.section,
  ).toBe("app-diagnostics");
});

it("finds Voice input, which this app hears by itself", () => {
  const [best] = findSettings("voice input", null, personal, false);
  expect(best?.entry.anchor).toBe("general-voice-input");
  expect(
    findSettings("swipe for back", null, personal, false)[0]?.entry.label,
  ).toBe("Swipe for back and forward");
});

it("opens a retired section's page in its place", () => {
  expect(sectionId("layout")).toBe("appearance");
  expect(sectionId("Overview")).toBe("host");
});

it("distinguishes an empty list from a refused session read", async () => {
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ sessions: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", http);
  const reads = createAccountReads(
    "https://example.invalid",
    () => "sample",
    new AbortController().signal,
  );
  await expect(reads.sessions()).resolves.toEqual([]);
  await expect(reads.sessions()).rejects.toThrow("Couldn't load sessions.");
});

it("discards an account response when the account lifetime has ended", async () => {
  const lifetime = new AbortController();
  vi.stubGlobal("fetch", async () => {
    lifetime.abort();
    return Response.json({ campaigns: [] });
  });
  const reads = createAccountReads(
    "https://example.invalid",
    () => "sample",
    lifetime.signal,
  );
  await expect(reads.offers()).rejects.toThrow("Couldn't load credit offers.");
});

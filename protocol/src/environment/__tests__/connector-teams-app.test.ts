import { describe, expect, it } from "vitest";
import {
  teamsAppResponseReaderSchema,
  teamsAppResponseSchema,
  teamsConnectionActionSchema,
  teamsConnectionResponseReaderSchema,
  teamsConnectionResponseSchema,
} from "../connector-teams-app";

const installKey = "22222222-2222-4222-8222-222222222222";
const teamId = "33333333-3333-4333-8333-333333333333";
const botAddress = "44444444-4444-4444-8444-444444444444";
const environmentId = "env-1";
const request = { ask: "add", link: "https://teams.microsoft.com/l/app/a" };
const connected = {
  state: "connected",
  installKey,
  access: "each",
  name: "Reviewer",
  teams: [{ teamId, name: "Engineering", state: "added", hearsAll: true }],
  removedInTeams: false,
  reached: true,
  change: null,
  openUrl: "https://teams.microsoft.com/l/channel/a",
  addUrl: "https://teams.microsoft.com/l/app/a",
  request,
};

describe("a bot's own Teams app", () => {
  it("drops what a later server adds, at every depth", () => {
    const later = {
      teamsApp: {
        ...connected,
        later: 1,
        teams: [{ ...connected.teams[0], later: 1 }],
        request: { ...request, later: 1 },
      },
      environmentId,
      botAddress,
      later: 1,
    };
    expect(teamsAppResponseReaderSchema.parse(later)).toEqual({
      teamsApp: connected,
      environmentId,
      botAddress,
    });
    expect(teamsAppResponseSchema.safeParse(later).success).toBe(false);
  });

  it.each(["http://teams.microsoft.com/l/app/a", "javascript:alert(1)", ""])(
    "refuses %j as an address to open",
    (openUrl) => {
      const answer = {
        teamsApp: { ...connected, openUrl },
        environmentId,
        botAddress,
      };
      expect(teamsAppResponseSchema.safeParse(answer).success).toBe(false);
      expect(teamsAppResponseReaderSchema.safeParse(answer).success).toBe(
        false,
      );
    },
  );

  it("names who or what a refusal is about", () => {
    const teamsApp = {
      state: "none",
      access: "full",
      refusal: "custom_apps_off",
      refusalName: "Acme",
      request: { ask: "custom_apps", link: request.link },
    };
    const answer = { teamsApp, environmentId, botAddress };
    expect(teamsAppResponseSchema.parse(answer)).toEqual(answer);
    expect(teamsAppResponseReaderSchema.parse(answer)).toEqual(answer);
  });

  it.each([
    ["asked", { state: "asked", answer: "waiting", request: null }],
    [
      "submitted",
      { state: "submitted", installKey, answer: "refused", request: null },
    ],
  ])("allows a %s state without a request to copy", (_label, teamsApp) => {
    const answer = { teamsApp, environmentId, botAddress };
    expect(teamsAppResponseSchema.parse(answer)).toEqual(answer);
    expect(teamsAppResponseReaderSchema.parse(answer)).toEqual(answer);
  });

  it("requires access on the bot app's sign_in state", () => {
    const withoutAccess = {
      state: "sign_in",
      reason: "approved",
      name: null,
      request: null,
    };
    const withAccess = {
      teamsApp: { ...withoutAccess, access: "each" },
      environmentId,
      botAddress,
    };
    expect(teamsAppResponseSchema.parse(withAccess)).toEqual(withAccess);
    expect(teamsAppResponseReaderSchema.parse(withAccess)).toEqual(withAccess);

    const missingAccess = {
      teamsApp: withoutAccess,
      environmentId,
      botAddress,
    };
    expect(teamsAppResponseSchema.safeParse(missingAccess).success).toBe(false);
    expect(teamsAppResponseReaderSchema.safeParse(missingAccess).success).toBe(
      false,
    );
  });
});

it("reads an environment's connection that a later server extends", () => {
  const teams = {
    state: "connected",
    access: "each",
    organization: "Acme",
    fullAsked: { answer: "waiting", request: { ...request, ask: "full" } },
    signIn: null,
  };
  const later = {
    teams: {
      ...teams,
      later: 1,
      fullAsked: { ...teams.fullAsked, later: 1 },
    },
  };
  expect(teamsConnectionResponseReaderSchema.parse(later)).toEqual({ teams });
  expect(teamsConnectionResponseSchema.safeParse(later).success).toBe(false);
});

it("allows null requests on an environment's asked and fullAsked states", () => {
  for (const teams of [
    { state: "asked", answer: "waiting", request: null },
    {
      state: "connected",
      access: "each",
      organization: "Acme",
      fullAsked: { answer: "refused", request: null },
      signIn: null,
    },
  ]) {
    expect(teamsConnectionResponseSchema.parse({ teams })).toEqual({ teams });
    expect(teamsConnectionResponseReaderSchema.parse({ teams })).toEqual({
      teams,
    });
  }
});

it("keeps an environment's sign_in state without access", () => {
  const signIn = {
    state: "sign_in",
    reason: "ended",
    name: "Priya Shah",
    request: null,
  };
  expect(teamsConnectionResponseSchema.parse({ teams: signIn })).toEqual({
    teams: signIn,
  });
  expect(teamsConnectionResponseReaderSchema.parse({ teams: signIn })).toEqual({
    teams: signIn,
  });

  const withAccess = { teams: { ...signIn, access: "full" } };
  expect(teamsConnectionResponseSchema.safeParse(withAccess).success).toBe(
    false,
  );
  expect(teamsConnectionResponseReaderSchema.parse(withAccess)).toEqual({
    teams: signIn,
  });
});

it("lets a request to an administrator name the bot, and nothing else", () => {
  for (const action of [
    { action: "ask_full" },
    { action: "ask_full", botAddress },
    { action: "cancel" },
  ])
    expect(teamsConnectionActionSchema.parse(action)).toEqual(action);
  for (const refused of [
    { action: "cancel", botAddress },
    { action: "ask_full", botAddress: "" },
  ])
    expect(teamsConnectionActionSchema.safeParse(refused).success).toBe(false);
});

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
      botAddress,
      later: 1,
    };
    expect(teamsAppResponseReaderSchema.parse(later)).toEqual({
      teamsApp: connected,
      botAddress,
    });
    expect(teamsAppResponseSchema.safeParse(later).success).toBe(false);
  });

  it.each(["http://teams.microsoft.com/l/app/a", "javascript:alert(1)", ""])(
    "refuses %j as an address to open",
    (openUrl) => {
      const answer = { teamsApp: { ...connected, openUrl }, botAddress };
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
    const answer = { teamsApp, botAddress };
    expect(teamsAppResponseSchema.parse(answer)).toEqual(answer);
    expect(teamsAppResponseReaderSchema.parse(answer)).toEqual(answer);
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

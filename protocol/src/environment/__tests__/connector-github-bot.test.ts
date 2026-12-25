import { describe, expect, it } from "vitest";
import {
  githubBotConnectRequest,
  githubBotRemoveLine,
} from "../connector-github-bot";

const ONE = ["@traycerai Reviewer"];
const TWO = ["@traycerai Reviewer", "@traycerai Reviewer 2"];

describe("what Remove from GitHub says goes", () => {
  it.each([
    {
      triggers: null,
      addresses: ONE,
      line: "Any triggers it has on GitHub are removed and it no longer answers to @traycerai Reviewer.",
    },
    {
      triggers: 0,
      addresses: ONE,
      line: "It no longer answers to @traycerai Reviewer.",
    },
    {
      triggers: 1,
      addresses: ONE,
      line: "Its trigger is removed and it no longer answers to @traycerai Reviewer.",
    },
    {
      triggers: 2,
      addresses: ONE,
      line: "Its 2 triggers are removed and it no longer answers to @traycerai Reviewer.",
    },
    {
      triggers: 0,
      addresses: TWO,
      line: "It no longer answers to @traycerai Reviewer or @traycerai Reviewer 2.",
    },
    {
      triggers: 1,
      addresses: TWO,
      line: "Its trigger is removed and it no longer answers to @traycerai Reviewer or @traycerai Reviewer 2.",
    },
    {
      triggers: 2,
      addresses: TWO,
      line: "Its 2 triggers are removed and it no longer answers to @traycerai Reviewer or @traycerai Reviewer 2.",
    },
  ])(
    "for $triggers triggers and $addresses.length addresses",
    ({ triggers, addresses, line }) => {
      expect(githubBotRemoveLine(triggers, addresses)).toBe(line);
    },
  );
});

describe("the request for someone who can connect GitHub", () => {
  it.each([
    {
      environment: "Acme Team",
      request: "Can you connect GitHub for Acme Team in Traycer?",
    },
    { environment: null, request: "Can you connect GitHub in Traycer?" },
  ])("names the environment $environment", ({ environment, request }) => {
    expect(githubBotConnectRequest(environment)).toBe(request);
  });
});

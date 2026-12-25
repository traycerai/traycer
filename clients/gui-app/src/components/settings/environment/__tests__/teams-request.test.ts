import { describe, expect, it } from "vitest";
import type { TeamsRequest } from "@traycer/protocol/environment/connector-teams-app";
import {
  teamsRequestText,
  type TeamsRequestSubject,
} from "@/components/settings/environment/teams-request";

const LINK = "https://traycer.example/connect/teams/7k4mq2xd";
const REVIEWER = { name: "Reviewer", description: null };

function textFor(
  ask: TeamsRequest["ask"],
  bot: TeamsRequestSubject["bot"],
): string {
  return teamsRequestText(
    { ask, link: LINK },
    { bot, approved: false, cannotAdd: null },
  );
}

describe("a copied Teams request", () => {
  it.each<TeamsRequest["ask"]>(["full", "submit", "publish", "sign_in", "add"])(
    "ends %s with the link, from a bot's row and from Settings",
    (ask) => {
      expect(textFor(ask, REVIEWER).endsWith(`: ${LINK}`)).toBe(true);
      expect(textFor(ask, null).endsWith(`: ${LINK}`)).toBe(true);
    },
  );

  it("asks for custom apps without a link", () => {
    expect(textFor("custom_apps", REVIEWER)).toBe(
      "Can you turn on custom apps in the Teams admin center? Our bot Reviewer needs it.",
    );
    expect(textFor("custom_apps", null)).toBe(
      "Can you turn on custom apps in the Teams admin center? Our bots need it.",
    );
  });

  it("puts a one-line description into the sentence", () => {
    const bot = { name: "Reviewer", description: "Reviews pull requests." };

    expect(textFor("publish", bot)).toContain(
      "It's our bot: reviews pull requests. It can read",
    );
  });

  it.each([
    ["a long one", `Reviews ${"every ".repeat(20)}pull request`],
    ["one of two sentences", "Reviews pull requests. Merges them"],
    ["one of two lines", "Reviews pull requests\nand merges them"],
  ])("leaves out %s", (_name, description) => {
    expect(textFor("publish", { name: "Reviewer", description })).toBe(
      textFor("publish", REVIEWER),
    );
  });
});

import { describe, expect, it } from "vitest";
import {
  slackAppResponseReaderSchema,
  slackAppResponseSchema,
} from "../connector-slack-app";

const installKey = "22222222-2222-4222-8222-222222222222";

/** Each state that carries an address of Slack's. */
const WITH_URL = {
  url: (url: string) => ({ state: "install", installKey, url }),
  openUrl: (openUrl: string) => ({
    state: "connected",
    installKey,
    name: "Triage Bot",
    openUrl,
  }),
};

describe.each(["url", "openUrl"] as const)("a Slack app's %s", (field) => {
  const read = (url: string): boolean[] =>
    [slackAppResponseSchema, slackAppResponseReaderSchema].map(
      (schema) => schema.safeParse({ slackApp: WITH_URL[field](url) }).success,
    );

  it.each([
    "https://slack.com/app_redirect?app=A1&team=T1",
    "https://acme.slack.com/oauth/v2/authorize?client_id=1",
    "https://acme.enterprise.slack.com/",
  ])("takes %s", (url) => {
    expect(read(url)).toEqual([true, true]);
  });

  it.each([
    "not a URL",
    "",
    "http://slack.com/app_redirect",
    "https://slack.com.example.com/",
    "https://notslack.com/",
    "https://example.com/slack.com",
  ])("refuses %j without throwing", (url) => {
    expect(read(url)).toEqual([false, false]);
  });
});

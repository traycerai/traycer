import { describe, expect, it } from "vitest";
import {
  GITLAB_NAME_TAKEN,
  gitlabBotResponseReaderSchema,
  gitlabBotResponseSchema,
  gitlabBotScopesSchema,
  gitlabNameTakenSchema,
} from "@traycer/protocol/environment/gitlab-bots";

const ID = "550e8400-e29b-41d4-a716-446655440000";
const URL = "https://gitlab.com/reviewer-acme";
const name = {
  username: "reviewer-acme",
  scope: "group",
  scopeId: "9",
  scopeLabel: "acme",
  url: URL,
};
const bot = {
  state: "failed",
  base: "reviewer",
  ending: "-acme",
  version: ID,
  names: [name],
  mentions: "all",
  missing: [{ projectId: "42", label: "acme/web", reason: "role" }],
  failure: { reason: "limit", groupLabel: "acme", url: URL },
};
const answer = { connection: null, bot };
const connectionOf = (count: number) => ({
  installKey: ID,
  state: "connected",
  account: "sam-acme",
  projects: {
    all: false,
    count,
    connected: Array.from({ length: count }, (_, index) => ({
      id: String(index + 1),
      label: "acme/web",
    })),
  },
});
/** The same answer as a later server sends it: a new field on every object. */
function withLaterFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withLaterFields);
  if (typeof value !== "object" || value === null) return value;
  const entries = Object.entries(value).map(([key, inner]) => [
    key,
    withLaterFields(inner),
  ]);
  return { ...Object.fromEntries(entries), extra: 1 };
}
const ids = (count: number) =>
  Array.from({ length: count }, (_, index) => String(index + 1));

describe("a bot on GitLab, as answered", () => {
  it("drops a later server's fields at every level, which the writer refuses", () => {
    const full = {
      connection: connectionOf(1),
      bot: {
        ...bot,
        mentions: [{ projectId: "42", label: "a", connected: true }],
      },
    };
    const later = withLaterFields(full);

    expect(gitlabBotResponseSchema.parse(full)).toEqual(full);
    expect(gitlabBotResponseSchema.safeParse(later).success).toBe(false);
    expect(gitlabBotResponseReaderSchema.parse(later)).toStrictEqual(full);
  });

  it("reads more connected projects than the server may name", () => {
    const longer = { connection: connectionOf(201), bot };

    expect(gitlabBotResponseSchema.safeParse(longer).success).toBe(false);
    expect(gitlabBotResponseReaderSchema.parse(longer)).toEqual(longer);
  });

  it("takes a bot with no account yet, which has no version", () => {
    const adding = { connection: null, bot: { ...bot, version: null } };

    expect(gitlabBotResponseSchema.parse(adding)).toEqual(adding);
    expect(gitlabBotResponseReaderSchema.parse(adding)).toEqual(adding);
  });

  it("refuses a bot that leaves its version out", () => {
    const { version, ...unversioned } = bot;
    const without = { connection: null, bot: unversioned };

    expect(version).toBe(ID);
    expect(gitlabBotResponseSchema.safeParse(without).success).toBe(false);
    expect(gitlabBotResponseReaderSchema.safeParse(without).success).toBe(
      false,
    );
  });

  it("reads a reason from a later server as refused, which the writer refuses", () => {
    const later = {
      connection: null,
      bot: {
        ...bot,
        missing: [{ ...bot.missing[0], reason: "banned" }],
        failure: { ...bot.failure, reason: "banned" },
      },
    };

    expect(gitlabBotResponseSchema.safeParse(later).success).toBe(false);
    const read = gitlabBotResponseReaderSchema.parse(later);
    expect(read.bot?.missing).toEqual([
      { ...bot.missing[0], reason: "refused" },
    ]);
    expect(read.bot?.failure).toEqual({ ...bot.failure, reason: "refused" });
  });

  it.each([
    "https://gitlab.com.example.test/reviewer-acme",
    "http://gitlab.com/reviewer-acme",
  ])("takes no link to %s", (url) => {
    for (const changed of [
      { ...bot, names: [{ ...name, url }] },
      { ...bot, failure: { ...bot.failure, url } },
    ]) {
      expect(
        gitlabBotResponseReaderSchema.safeParse({ ...answer, bot: changed })
          .success,
      ).toBe(false);
    }
  });
});

describe("where a bot hears mentions", () => {
  it.each([
    { title: "all", scopes: "all", accepted: true },
    { title: "no project", scopes: [], accepted: false },
    { title: "1,000 projects", scopes: ids(1_000), accepted: true },
    { title: "1,001 projects", scopes: ids(1_001), accepted: false },
  ])("answers $accepted to $title", ({ scopes, accepted }) => {
    expect(gitlabBotScopesSchema.safeParse(scopes).success).toBe(accepted);
  });
});

describe("the body of a taken name", () => {
  it("names the full name tried", () => {
    const body = {
      code: GITLAB_NAME_TAKEN,
      details: { username: "reviewer-acme" },
    };

    expect(gitlabNameTakenSchema.parse(body)).toEqual(body);
    expect(
      gitlabNameTakenSchema.safeParse({ code: GITLAB_NAME_TAKEN }).success,
    ).toBe(false);
  });
});

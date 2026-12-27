import { describe, expect, it } from "vitest";
import {
  JIRA_APP_COPY,
  jiraAppBotsResponseReaderSchema,
  jiraAppResponseReaderSchema,
  jiraAppResponseSchema,
  type JiraAppTrigger,
} from "../connector-jira-app";

const ONE =
  "stops answering in Jira now. Its name stays in Jira's @ list until a Jira admin uninstalls it.";
const MANY =
  "stop answering in Jira now. Their names stay in Jira's @ list until a Jira admin uninstalls them.";

const SITE = "https://acme.atlassian.net";
const NEW: JiraAppTrigger = { kinds: ["issue.created"], place: "Support" };
const ASSIGNED: JiraAppTrigger = { kinds: ["issue.assigned"], place: "Ops" };
const MOVED: JiraAppTrigger = { kinds: ["issue.transitioned"], place: "Ops" };

describe("where a bot in Jira is said to be", () => {
  it("adds the site to the name only when given one", () => {
    expect(JIRA_APP_COPY.connected("Triage", null)).toBe("@Triage");
    expect(JIRA_APP_COPY.connected("Triage", SITE)).toBe(
      "@Triage · acme.atlassian.net",
    );
  });

  it("names one site it was installed in, and not several", () => {
    expect(JIRA_APP_COPY.installed([SITE])).toBe(
      "Installed in acme.atlassian.net",
    );
    expect(
      JIRA_APP_COPY.installed([SITE, "https://acme-labs.atlassian.net"]),
    ).toBe("Installed in several Jiras");
  });
});

describe("what removing a bot from Jira stops", () => {
  it.each<{ stops: string; triggers: JiraAppTrigger[] }>([
    { stops: "", triggers: [] },
    { stops: ", and new issues in Support stop", triggers: [NEW] },
    {
      stops: ", and new issues in Support and assigned issues in Ops stop",
      triggers: [NEW, ASSIGNED],
    },
    { stops: ", and 3 triggers stop", triggers: [NEW, ASSIGNED, MOVED] },
    {
      stops: ", and new issues and status changes in Support stop",
      triggers: [
        { kinds: ["issue.created", "issue.transitioned"], place: "Support" },
      ],
    },
    {
      stops: ", and 1 trigger stops",
      triggers: [{ ...MOVED, place: null }],
    },
    {
      stops: ", and 2 triggers stop",
      triggers: [NEW, { ...MOVED, place: null }],
    },
  ])("says '$stops'", ({ stops, triggers }) => {
    expect(JIRA_APP_COPY.removing("Reviewer", triggers)).toBe(
      `Reviewer stops answering in Jira now${stops}. Its name stays in Jira's @ list until a Jira admin uninstalls it.`,
    );
  });
});

describe("what leaving Jira costs", () => {
  it("counts triggers for a single bot too", () => {
    expect(JIRA_APP_COPY.leaving(["Reviewer"], 1, 3)).toBe(
      "Reviewer stops answering in Jira now, and 3 triggers stop. Its name stays in Jira's @ list until a Jira admin uninstalls it.",
    );
  });

  it.each([
    { names: ["Reviewer"], count: 1, line: `Reviewer ${ONE}` },
    {
      names: ["Reviewer", "Triage"],
      count: 2,
      line: `Reviewer and Triage ${MANY}`,
    },
    {
      names: ["Reviewer", "Triage", "Scout", "Scribe", "Fixer"],
      count: 5,
      line: `Reviewer, Triage, Scout and 2 more ${MANY}`,
    },
    {
      names: ["Reviewer", "Triage"],
      count: 4,
      line: `Reviewer, Triage and 2 more ${MANY}`,
    },
    { names: [], count: 2, line: `2 bots ${MANY}` },
  ])("names $names of $count", ({ names, count, line }) => {
    expect(JIRA_APP_COPY.leaving(names, count, undefined)).toBe(line);
  });
});

const UNKNOWN = { state: "migrating", installKey: "a-later-fact" };
const NONE = { state: "none", refusal: null };
const CREATING = {
  state: "creating",
  installKey: "44444444-4444-4444-8444-444444444444",
};

function bot(id: string, jiraApp: object) {
  return {
    taskId: `task-${id}`,
    botOwnerKey: `owner-${id}`,
    botChatId: `chat-${id}`,
    title: id,
    canEdit: true,
    jiraApp,
  };
}

describe("a bot in a state this build doesn't know", () => {
  it("is unavailable in the list, and the other bots stay as they are", () => {
    expect(
      jiraAppBotsResponseReaderSchema.parse({
        available: true,
        bots: [bot("a", NONE), bot("b", UNKNOWN), bot("c", CREATING)],
      }),
    ).toEqual({
      available: true,
      bots: [
        bot("a", NONE),
        bot("b", { state: "unavailable" }),
        bot("c", CREATING),
      ],
    });
  });

  it("is unavailable when read alone", () => {
    expect(jiraAppResponseReaderSchema.parse({ jiraApp: UNKNOWN })).toEqual({
      jiraApp: { state: "unavailable" },
    });
  });

  it("is refused by the strict answer", () => {
    expect(
      jiraAppResponseSchema.safeParse({ jiraApp: { state: "migrating" } })
        .success,
    ).toBe(false);
  });
});

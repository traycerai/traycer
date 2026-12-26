import { describe, expect, it } from "vitest";
import {
  hostNotificationCloudEntrySchemaV215,
  visibleHostNotificationKinds,
  type HostNotificationsSurface,
} from "@traycer/protocol/host/notifications/host-notifications";
import { formatHostNotificationPresentation } from "@traycer/protocol/host/notifications/presentation";

const PAYLOAD = {
  kind: "bot_service",
  epicId: "task-1",
  chatId: "chat-1",
  chatTitle: "Triage bot",
  taskTitle: "Checkout",
  service: "slack",
  cause: "credits",
  account: null,
} as const;

function presentationOf(payload: unknown, resolvedAt: number | null) {
  return formatHostNotificationPresentation(
    hostNotificationCloudEntrySchemaV215.parse({
      id: "entry-1",
      updatedAt: 10,
      readAt: null,
      epicId: "task-1",
      chatId: "chat-1",
      kind: "bot.service",
      sourceRef: null,
      severity: "needs_action",
      outcome: null,
      resolvedAt,
      payload,
    }),
  );
}

describe("bot.service presentation", () => {
  it.each([
    { name: "no credits", payload: PAYLOAD, status: "Out of credits" },
    {
      name: "a signed-out account",
      payload: { ...PAYLOAD, cause: "sign_in", account: "Work" },
      status: "Work can’t be used right now",
    },
    {
      name: "a sign-in with no account name",
      payload: { ...PAYLOAD, cause: "sign_in" },
      status: "Its AI account can’t be used right now",
    },
  ])("says why the bot can't answer: $name", ({ payload, status }) => {
    expect(presentationOf(payload, null)).toEqual({
      title: "Checkout",
      body: `Triage bot • ${status}`,
    });
  });

  it("says the bot answers again once the row is resolved", () => {
    expect(presentationOf(PAYLOAD, 20).body).toBe(
      "Triage bot • Answering again",
    );
  });

  it.each([null, 20])(
    "names the service of a message that failed, open or settled (%s)",
    (resolvedAt) => {
      expect(
        presentationOf({ ...PAYLOAD, cause: "post_failed" }, resolvedAt).body,
      ).toBe("Triage bot • A message to Slack failed");
    },
  );

  it("says only that the bot needs you for a cause it does not know", () => {
    expect(presentationOf({ ...PAYLOAD, cause: "billing" }, null).body).toMatch(
      / • Needs you$/,
    );
  });
});

describe("bot.service presentation when a service ended access", () => {
  const ended = {
    ...PAYLOAD,
    chatTitle: "Incident triage",
    service: "pagerduty",
    cause: "access_ended",
  };

  it.each([
    {
      name: "one bot",
      payload: ended,
      title: "Incident triage needs you",
    },
    {
      name: "more bots",
      payload: { ...ended, otherBots: 2 },
      title: "Incident triage and 2 more need you",
    },
    {
      name: "an untitled bot",
      payload: { ...ended, chatTitle: "" },
      title: "Your bot needs you",
    },
  ])("says who needs the person: $name", ({ payload, title }) => {
    expect(presentationOf(payload, null)).toEqual({
      title,
      body: "PagerDuty access ended",
    });
  });

  it("says the service is connected once the row is resolved", () => {
    expect(presentationOf(ended, 20)).toEqual({
      title: "Incident triage",
      body: "PagerDuty connected",
    });
  });
});

describe("who is sent bot.service", () => {
  it.each<{
    surface: HostNotificationsSurface["method"];
    major: number;
    before: number;
    from: number;
  }>([
    { surface: "host.notifications.list", major: 2, before: 7, from: 8 },
    {
      surface: "host.notifications.feed.subscribe",
      major: 1,
      before: 11,
      from: 12,
    },
    {
      surface: "host.notifications.cloudFeed.subscribe",
      major: 1,
      before: 14,
      from: 15,
    },
  ])(
    "$surface carries it from minor $from",
    ({ surface, major, before, from }) => {
      expect(
        visibleHostNotificationKinds(
          { method: surface },
          { major, minor: before },
        ),
      ).not.toContain("bot.service");
      expect(
        visibleHostNotificationKinds(
          { method: surface },
          { major, minor: from },
        ),
      ).toContain("bot.service");
    },
  );
});

import { describe, expect, it } from "vitest";
import {
  hostNotificationCloudEntrySchemaV215,
  visibleHostNotificationKinds,
  type HostNotificationsSurface,
} from "@traycer/protocol/host/notifications/host-notifications";
import { formatHostNotificationPresentation } from "@traycer/protocol/host/notifications/presentation";

const TOLD = {
  kind: "bot_told",
  epicId: "task-1",
  chatId: "chat-1",
  messageId: "message-1",
  title: "Incident triage found a cause",
  message: "The deploy at 9:40 broke checkout.",
} as const;

const APPROVED = {
  kind: "connector_approved",
  environmentId: "environment-1",
  catalogueId: "sentry",
  title: "A Sentry admin approved Acme",
  message: "Sentry",
} as const;

function presentationOf(kind: string, payload: unknown) {
  return formatHostNotificationPresentation(
    hostNotificationCloudEntrySchemaV215.parse({
      id: "entry-1",
      updatedAt: 10,
      readAt: null,
      epicId: "task-1",
      chatId: "chat-1",
      kind,
      sourceRef: null,
      severity: "done",
      outcome: "completed",
      resolvedAt: null,
      payload,
    }),
  );
}

describe("bot.told and connector.approved presentation", () => {
  it.each([
    { kind: "bot.told", payload: TOLD },
    { kind: "connector.approved", payload: APPROVED },
  ])("shows the title and message of $kind", ({ kind, payload }) => {
    expect(presentationOf(kind, payload)).toEqual({
      title: payload.title,
      body: payload.message,
    });
  });

  it.each([
    {
      kind: "bot.told",
      title: "Your bot has an answer",
      body: "Open the chat to read it",
    },
    {
      kind: "connector.approved",
      title: "A connector was approved",
      body: "Connect it under Connectors in Settings",
    },
  ])(
    "says something safe for a $kind payload it can't read",
    ({ kind, title, body }) => {
      expect(presentationOf(kind, { kind: "later" })).toEqual({ title, body });
    },
  );
});

interface Line {
  readonly surface: HostNotificationsSurface["method"];
  readonly major: number;
  readonly minor: number;
}

function kindsSentTo({ surface, major, minor }: Line) {
  return visibleHostNotificationKinds({ method: surface }, { major, minor });
}

describe("who is sent bot.told and connector.approved", () => {
  it.each<Line>([
    { surface: "host.notifications.list", major: 2, minor: 8 },
    { surface: "host.notifications.feed.subscribe", major: 1, minor: 12 },
    { surface: "host.notifications.cloudFeed.subscribe", major: 1, minor: 15 },
  ])("$surface carries bot.told from minor $minor", (line) => {
    expect(kindsSentTo(line)).toContain("bot.told");
    expect(kindsSentTo({ ...line, minor: line.minor - 1 })).not.toContain(
      "bot.told",
    );
  });

  it("sends connector.approved on the cloud feed alone, from 1.15", () => {
    const cloud: Line = {
      surface: "host.notifications.cloudFeed.subscribe",
      major: 1,
      minor: 15,
    };

    expect(kindsSentTo(cloud)).toContain("connector.approved");
    for (const without of [
      { ...cloud, minor: 14 },
      { surface: "host.notifications.list", major: 2, minor: 8 },
      { surface: "host.notifications.feed.subscribe", major: 1, minor: 12 },
    ] as const) {
      expect(kindsSentTo(without)).not.toContain("connector.approved");
    }
  });
});

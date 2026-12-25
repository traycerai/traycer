import "../../../task/__tests__/storage";
import {
  hostNotificationCloudEntrySchemaV214,
  hostNotificationsCloudFeedRowSchemaV114,
  type HostNotificationCloudEntryV214,
} from "@traycer/protocol/host/notifications/contracts";
import { NotificationDeliveryReceipts } from "@traycer-clients/shared/notifications/feed-delivery";
import { beforeEach, expect, it } from "vitest";
import { announced, type Attention } from "../announce";
import type { NoticeArrivals } from "../../../../live/directory/notifications/session";

let receipts: NotificationDeliveryReceipts;
beforeEach(() => {
  receipts = new NotificationDeliveryReceipts(100);
});

const stopped = hostNotificationCloudEntrySchemaV214.parse({
  id: "entry",
  updatedAt: 10,
  readAt: null,
  kind: "agent.stopped",
  sourceRef: null,
  severity: "done",
  outcome: "completed",
  epicId: "task",
  chatId: "chat",
  payload: {
    kind: "chat",
    epicId: "task",
    chatId: "chat",
    agentName: "Agent",
    taskTitle: "Task",
    outcome: "completed",
  },
});

function request(resolvedAt: number | null) {
  return hostNotificationCloudEntrySchemaV214.parse({
    id: "request",
    updatedAt: 10,
    readAt: null,
    kind: "request.opened",
    sourceRef: "request-1",
    severity: "needs_action",
    outcome: null,
    resolvedAt,
    epicId: "task",
    chatId: "chat",
    payload: {
      kind: "agent_request",
      epicId: "task",
      chatId: "chat",
      chatTitle: "Chat",
      taskTitle: "Task",
      requestId: "request-1",
      requestKind: "input",
    },
  });
}

function reply(updatedAt: number, burstAt: number) {
  return hostNotificationCloudEntrySchemaV214.parse({
    ...stopped,
    updatedAt,
    payload: {
      ...Object(stopped.payload),
      personReply: { preview: "Hi", burstAt, count: 1 },
    },
  });
}

function fromHost(
  entry: HostNotificationCloudEntryV214,
  hostId: string,
): NoticeArrivals {
  return { lane: "host", hostId, entries: [entry] };
}

/** The cloud's copy, which names the host's entry by `coalesceKey`. */
function fromCloud(
  entry: HostNotificationCloudEntryV214,
  originHostId: string,
): NoticeArrivals {
  return {
    lane: "cloud",
    rows: [
      hostNotificationsCloudFeedRowSchemaV114.parse({
        entryId: `cloud-${entry.id}`,
        originHostId,
        coalesceKey: entry.id,
        entry: { ...entry, id: `cloud-${entry.id}` },
        presentation: { epicTitle: null, chatTitle: null },
      }),
    ],
  };
}

const HOST = "00000000-0000-0000-0000-000000000001";
const OTHER = "00000000-0000-0000-0000-000000000002";

const here: Attention = {
  userId: "user",
  present: true,
  looking: null,
  interrupts: () => true,
};
const onChat: Attention = {
  ...here,
  looking: { originHostId: HOST, entity: { epicId: "task", chatId: "chat" } },
};

function shows(arrivals: NoticeArrivals, attention: Attention) {
  return announced(arrivals, receipts, attention).length;
}

it.each([
  ["cloud", fromCloud, fromHost],
  ["host", fromHost, fromCloud],
])("announces once when the %s copy comes first", (_, first, second) => {
  expect(shows(first(stopped, HOST), here)).toBe(1);
  expect(shows(second(stopped, HOST), here)).toBe(0);
});

it("stays silent for the chat on screen, but not for its namesake elsewhere", () => {
  expect(shows(fromHost(stopped, HOST), onChat)).toBe(0);
  expect(shows(fromHost(stopped, OTHER), onChat)).toBe(1);
});

it("announces the other copy of one held back only while on screen", () => {
  expect(shows(fromHost(stopped, HOST), onChat)).toBe(0);
  expect(shows(fromCloud(stopped, HOST), here)).toBe(1);
});

it.each<[string, Attention]>([
  ["a muted kind", { ...here, interrupts: (kind) => kind !== "done" }],
  ["an arrival while the app is away", { ...here, present: false }],
])("stays silent for %s and does not replay it", (_, held) => {
  expect(shows(fromHost(stopped, HOST), held)).toBe(0);
  expect(shows(fromCloud(stopped, HOST), here)).toBe(0);
});

it("stays silent for a read notice and a resolved request", () => {
  expect(shows(fromHost({ ...stopped, readAt: 11 }, HOST), here)).toBe(0);
  expect(shows(fromHost(request(11), HOST), here)).toBe(0);
  receipts = new NotificationDeliveryReceipts(100);
  expect(shows(fromHost(request(null), HOST), here)).toBe(1);
});

it.each([
  ["cloud", true],
  ["host", false],
])(
  "announces a request once when the %s copy comes first and only the host names it",
  (_, cloudFirst) => {
    const cloud = fromCloud({ ...request(null), sourceRef: null }, HOST);
    const host = fromHost(request(null), HOST);
    expect(shows(cloudFirst ? cloud : host, here)).toBe(1);
    expect(shows(cloudFirst ? host : cloud, here)).toBe(0);
  },
);

it("stays silent for a stale copy of an answered request", () => {
  expect(shows(fromHost(request(11), HOST), here)).toBe(0);
  expect(shows(fromCloud(request(null), HOST), here)).toBe(0);
});

it("announces a later occurrence of the same notice", () => {
  expect(shows(fromHost(stopped, HOST), here)).toBe(1);
  expect(shows(fromHost({ ...stopped, updatedAt: 20 }, HOST), here)).toBe(1);
});

it("announces one burst of replies once", () => {
  expect(shows(fromHost(reply(10, 5), HOST), here)).toBe(1);
  expect(shows(fromHost(reply(20, 5), HOST), here)).toBe(0);
  expect(shows(fromHost(reply(30, 25), HOST), here)).toBe(1);
});

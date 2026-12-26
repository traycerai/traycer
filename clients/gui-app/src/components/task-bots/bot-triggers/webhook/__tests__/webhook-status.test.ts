import { describe, expect, it } from "vitest";
import type {
  ConnectorWebhook,
  ConnectorWebhookRefusalReason,
} from "@traycer/protocol/environment/connector-webhooks";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import {
  webhookRequestMark,
  type WebhookPress,
  type WebhookPressResult,
} from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import {
  webhookStatus,
  type WebhookStatus,
} from "@/components/task-bots/bot-triggers/webhook/webhook-status";
import { ALERTS } from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";

/** Friday 25 December 2026, 18:40, where the test runs. */
const NOW = new Date(2026, 11, 25, 18, 40).getTime();
const COMPUTER = "Maya's MacBook";
/** 18:31, as the bot's conversation writes it. */
const CLOCK = courierClockLabel(new Date(2026, 11, 25, 18, 31).getTime());

function minutesAgo(minutes: number): string {
  return new Date(NOW - minutes * 60_000).toISOString();
}

function told(webhook: ConnectorWebhook): WebhookStatus {
  return webhookStatus(webhook, {
    press: null,
    now: NOW,
    computer: COMPUTER,
  });
}

function pressed(
  webhook: ConnectorWebhook,
  result: WebhookPressResult,
  offline: boolean,
): WebhookPress {
  return { result, offline, at: NOW, mark: webhookRequestMark(webhook) };
}

function status(
  tone: WebhookStatus["tone"],
  text: string,
  marks: {
    readonly opensRequests: boolean;
    readonly asksForKey: boolean;
  },
): WebhookStatus {
  return { tone, text, ...marks, answersPress: false };
}

const PLAIN = { opensRequests: false, asksForKey: false };
const LISTED = { opensRequests: true, asksForKey: false };
const FOR_KEY = { opensRequests: false, asksForKey: true };

const WAITING: ConnectorWebhook["waiting"] = {
  count: 3,
  since: new Date(2026, 11, 25, 18, 31).toISOString(),
};

function refused(
  reason: ConnectorWebhookRefusalReason,
  at: string,
): ConnectorWebhook["lastRefused"] {
  return { at, reason };
}

describe("webhookStatus, one line of the table at a time", () => {
  it.each<[string, Partial<ConnectorWebhook>, WebhookStatus]>([
    [
      "requests waiting for the bot's computer",
      { waiting: WAITING },
      status(
        "bad",
        `3 requests waiting since ${CLOCK} for Maya's MacBook`,
        PLAIN,
      ),
    ],
    [
      "one request waiting since another day",
      {
        waiting: {
          count: 1,
          since: new Date(2026, 11, 24, 18, 31).toISOString(),
        },
      },
      status(
        "bad",
        `1 request waiting since Thu ${CLOCK} for Maya's MacBook`,
        PLAIN,
      ),
    ],
    [
      "paused with requests not delivered",
      { state: "paused", notDelivered: 3 },
      status("bad", "Paused · 3 requests not delivered", LISTED),
    ],
    ["paused", { state: "paused" }, status("quiet", "Paused", PLAIN)],
    [
      "a wrong key",
      { lastRefused: refused("wrong_key", minutesAgo(1)) },
      status("bad", "Request refused 1 min ago · wrong key", LISTED),
    ],
    [
      "the old key",
      { lastRefused: refused("old_key", minutesAgo(1)) },
      status("bad", "Old key refused 1 min ago", LISTED),
    ],
    [
      "no key",
      { lastRefused: refused("no_key", minutesAgo(1)) },
      status("bad", "Request refused 1 min ago · no key", FOR_KEY),
    ],
    [
      "a signature not recognised",
      { lastRefused: refused("signature_not_recognised", minutesAgo(1)) },
      status(
        "bad",
        "Request refused 1 min ago · signature not recognised",
        FOR_KEY,
      ),
    ],
    [
      "a body too large",
      { lastRefused: refused("too_large", minutesAgo(1)) },
      status("bad", "Request refused 1 min ago", LISTED),
    ],
    [
      "a request that was not a POST",
      { lastRefused: refused("not_a_post", minutesAgo(1)) },
      status("bad", "Request refused 1 min ago", LISTED),
    ],
    [
      "requests not delivered during a pause that has ended",
      { notDelivered: 3 },
      status("bad", "3 requests not delivered", LISTED),
    ],
    [
      "a new key with no request yet",
      { changed: { what: "key", at: minutesAgo(9) } },
      status("quiet", "No requests with the new key yet", PLAIN),
    ],
    [
      "a new address with no request yet",
      { changed: { what: "address", at: minutesAgo(9) } },
      status("quiet", "No requests at the new address yet", PLAIN),
    ],
    [
      "only a test",
      { lastTest: minutesAgo(2) },
      status("quiet", "Test arrived · no requests yet", PLAIN),
    ],
    [
      "a delivered request",
      { lastDelivered: minutesAgo(2) },
      status("ok", "Last request 2 min ago", PLAIN),
    ],
    ["nothing", {}, status("quiet", "No requests yet", PLAIN)],
  ])("tells of %s", (_name, facts, expected) => {
    expect(told({ ...ALERTS, ...facts })).toEqual(expected);
  });

  it("leaves out the computer it does not know", () => {
    expect(
      webhookStatus(
        { ...ALERTS, waiting: WAITING },
        { press: null, now: NOW, computer: null },
      ).text,
    ).toBe(`3 requests waiting since ${CLOCK}`);
  });
});

describe("webhookStatus, where two lines apply", () => {
  it.each<[string, Partial<ConnectorWebhook>, string]>([
    [
      "waiting before paused",
      { waiting: WAITING, state: "paused", notDelivered: 2 },
      `3 requests waiting since ${CLOCK} for Maya's MacBook`,
    ],
    [
      "paused before refused",
      { state: "paused", lastRefused: refused("wrong_key", minutesAgo(1)) },
      "Paused",
    ],
    [
      "refused before not delivered",
      { notDelivered: 3, lastRefused: refused("wrong_key", minutesAgo(1)) },
      "Request refused 1 min ago · wrong key",
    ],
    [
      "not delivered before a new key",
      { notDelivered: 3, changed: { what: "key", at: minutesAgo(9) } },
      "3 requests not delivered",
    ],
    [
      "a new key before a test",
      {
        changed: { what: "key", at: minutesAgo(9) },
        lastTest: minutesAgo(2),
      },
      "No requests with the new key yet",
    ],
    [
      "the last request before a test",
      { lastDelivered: minutesAgo(5), lastTest: minutesAgo(2) },
      "Last request 5 min ago",
    ],
    [
      "a request after the new key, not the key",
      {
        changed: { what: "key", at: minutesAgo(9) },
        lastDelivered: minutesAgo(2),
      },
      "Last request 2 min ago",
    ],
    [
      "a request after the refused one, not the refusal",
      {
        lastDelivered: minutesAgo(2),
        lastRefused: refused("wrong_key", minutesAgo(5)),
      },
      "Last request 2 min ago",
    ],
    [
      "the new key, not a refusal from before it",
      {
        changed: { what: "key", at: minutesAgo(3) },
        lastRefused: refused("wrong_key", minutesAgo(5)),
      },
      "No requests with the new key yet",
    ],
    [
      "the new address, not a refusal from before it",
      {
        changed: { what: "address", at: minutesAgo(3) },
        lastRefused: refused("wrong_key", minutesAgo(5)),
      },
      "No requests at the new address yet",
    ],
  ])("tells %s", (_name, facts, text) => {
    expect(told({ ...ALERTS, ...facts }).text).toBe(text);
  });
});

describe("webhookStatus after a press", () => {
  const waiting: ConnectorWebhook = { ...ALERTS, waiting: WAITING };

  it.each<[WebhookPressResult, boolean, string]>([
    ["pause-failed", true, "Couldn’t pause · no connection"],
    ["resume-failed", false, "Couldn’t resume"],
    ["copy-failed", false, "Couldn’t copy"],
    ["test-failed", false, "Test failed"],
  ])("says %s before anything else", (result, offline, text) => {
    expect(
      webhookStatus(waiting, {
        press: pressed(waiting, result, offline),
        now: NOW,
        computer: COMPUTER,
      }),
    ).toEqual({
      tone: "bad",
      text,
      opensRequests: false,
      asksForKey: false,
      answersPress: true,
    });
  });

  it("says a test arrived for a minute, and not after", () => {
    const press = pressed(ALERTS, "test-arrived", false);
    const at = (now: number): string =>
      webhookStatus(ALERTS, { press, now, computer: null }).text;

    expect(at(NOW + 59_000)).toBe("Test arrived just now");
    expect(at(NOW + 60_000)).toBe("No requests yet");
  });

  it("drops the press once a request has come since", () => {
    const press = pressed(ALERTS, "pause-failed", false);
    const next = { ...ALERTS, lastDelivered: minutesAgo(1) };

    expect(webhookStatus(next, { press, now: NOW, computer: null }).text).toBe(
      "Last request 1 min ago",
    );
  });
});

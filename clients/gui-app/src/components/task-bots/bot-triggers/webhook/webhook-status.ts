import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import {
  webhookRequestMark,
  type WebhookPress,
} from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";

/** `ok` is a green dot, `quiet` a grey one, `bad` amber dot and words. */
export type WebhookStatusTone = "ok" | "quiet" | "bad";

export interface WebhookStatus {
  readonly tone: WebhookStatusTone;
  readonly text: string;
  /** Whether the line opens Recent requests, which lists what it tells about. */
  readonly opensRequests: boolean;
  /** Whether what it tells is put right in the Key window. */
  readonly asksForKey: boolean;
  /** Whether it answers a press, and so is read out as it appears. */
  readonly answersPress: boolean;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });

/**
 * The time as the bot's conversation writes it, with the weekday ahead of it
 * on another day: nothing listed is older than a week.
 */
export function webhookClock(at: string, now: number): string {
  const date = new Date(at);
  const time = courierClockLabel(date.getTime());
  return date.toDateString() === new Date(now).toDateString()
    ? time
    : `${weekday.format(date)} ${time}`;
}

function ago(at: string, now: number): string {
  const ms = now - Date.parse(at);
  if (ms < MINUTE_MS) return "just now";
  if (ms < HOUR_MS) return `${Math.floor(ms / MINUTE_MS)} min ago`;
  if (ms < DAY_MS) return `${Math.floor(ms / HOUR_MS)} h ago`;
  const days = Math.floor(ms / DAY_MS);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

export function webhookRequestCount(count: number): string {
  return `${count} ${count === 1 ? "request" : "requests"}`;
}

function isAfter(at: string | null, other: string | null): boolean {
  if (at === null) return false;
  return other === null || Date.parse(at) > Date.parse(other);
}

const PRESS_FAILED = {
  "pause-failed": "Couldn’t pause",
  "resume-failed": "Couldn’t resume",
  "copy-failed": "Couldn’t copy",
  "test-failed": "Test failed",
} as const;

/** What a failed press says, with the reason where nothing answered. */
export function webhookFailure(words: string, offline: boolean): string {
  return offline ? `${words} · no connection` : words;
}

function pressStatus(press: WebhookPress, now: number): WebhookStatus | null {
  if (press.result === "test-arrived") {
    return now - press.at < MINUTE_MS
      ? {
          tone: "ok",
          text: "Test arrived just now",
          opensRequests: false,
          asksForKey: false,
          answersPress: true,
        }
      : null;
  }
  return {
    tone: "bad",
    text: webhookFailure(PRESS_FAILED[press.result], press.offline),
    opensRequests: false,
    asksForKey: false,
    answersPress: true,
  };
}

function line(
  tone: WebhookStatusTone,
  text: string,
  opensRequests: boolean,
): WebhookStatus {
  return { tone, text, opensRequests, asksForKey: false, answersPress: false };
}

function keyLine(text: string): WebhookStatus {
  return { ...line("bad", text, false), asksForKey: true };
}

interface WebhookStatusFacts {
  readonly press: WebhookPress | null;
  readonly now: number;
  /** The bot's computer by name, or null while the app does not know it. */
  readonly computer: string | null;
}

/** The one line a webhook says about itself: the first that applies. */
export function webhookStatus(
  webhook: ConnectorWebhook,
  facts: WebhookStatusFacts,
): WebhookStatus {
  const { press, now } = facts;
  return (
    (press !== null && press.mark === webhookRequestMark(webhook)
      ? pressStatus(press, now)
      : null) ??
    waitingStatus(webhook, facts) ??
    pausedStatus(webhook) ??
    refusedStatus(webhook, now) ??
    settledStatus(webhook, now)
  );
}

function waitingStatus(
  { waiting }: ConnectorWebhook,
  { now, computer }: WebhookStatusFacts,
): WebhookStatus | null {
  if (waiting === null) return null;
  const since = `${webhookRequestCount(waiting.count)} waiting since ${webhookClock(waiting.since, now)}`;
  return line(
    "bad",
    computer === null ? since : `${since} for ${computer}`,
    false,
  );
}

function pausedStatus(webhook: ConnectorWebhook): WebhookStatus | null {
  if (webhook.state !== "paused") return null;
  return webhook.notDelivered > 0
    ? line("bad", `Paused · ${missed(webhook)}`, true)
    : line("quiet", "Paused", false);
}

function missed({ notDelivered }: ConnectorWebhook): string {
  return `${webhookRequestCount(notDelivered)} not delivered`;
}

/** Only while the refused request is the latest, and came after the last new key or address. */
function refusedStatus(
  { lastRefused, lastDelivered, changed }: ConnectorWebhook,
  now: number,
): WebhookStatus | null {
  if (
    lastRefused === null ||
    !isAfter(lastRefused.at, lastDelivered) ||
    !isAfter(lastRefused.at, changed?.at ?? null)
  ) {
    return null;
  }
  const when = ago(lastRefused.at, now);
  switch (lastRefused.reason) {
    case "old_key":
      return line("bad", `Old key refused ${when}`, true);
    case "wrong_key":
      return line("bad", `Request refused ${when} · wrong key`, true);
    case "no_key":
      return keyLine(`Request refused ${when} · no key`);
    case "signature_not_recognised":
      return keyLine(`Request refused ${when} · signature not recognised`);
    case "too_large":
    case "not_a_post":
      return line("bad", `Request refused ${when}`, true);
  }
}

function settledStatus(webhook: ConnectorWebhook, now: number): WebhookStatus {
  const { lastDelivered, changed } = webhook;
  if (webhook.notDelivered > 0) return line("bad", missed(webhook), true);
  if (changed !== null && !isAfter(lastDelivered, changed.at)) {
    return line(
      "quiet",
      changed.what === "key"
        ? "No requests with the new key yet"
        : "No requests at the new address yet",
      false,
    );
  }
  if (lastDelivered !== null) {
    return line("ok", `Last request ${ago(lastDelivered, now)}`, false);
  }
  return line(
    "quiet",
    webhook.lastTest === null
      ? "No requests yet"
      : "Test arrived · no requests yet",
    false,
  );
}

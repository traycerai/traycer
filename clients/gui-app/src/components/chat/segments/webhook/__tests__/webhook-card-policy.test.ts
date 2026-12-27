import { describe, expect, it } from "vitest";
import type { WebhookStamp } from "@traycer/protocol/environment/connector-webhooks";
import {
  ALERTS,
  ALERTS_ID,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import {
  webhookCardView,
  type WebhookCardView,
  type WebhookKnown,
} from "../webhook-card-policy";

const UNKNOWN: WebhookKnown = { kind: "unknown" };
const GONE: WebhookKnown = { kind: "gone" };
const PAUSED: WebhookKnown = {
  kind: "found",
  current: true,
  webhook: { ...ALERTS, state: "paused" },
};
const ACTIVE: WebhookKnown = {
  kind: "found",
  webhook: ALERTS,
  current: true,
};

function stamp(changes: Partial<WebhookStamp>): WebhookStamp {
  return {
    kind: "ask",
    bindingId: ALERTS_ID,
    name: "Stamped name",
    instruction: "Stamped instruction.",
    receiverChatId: "stamped-chat",
    state: "waiting",
    reason: null,
    ...changes,
  };
}

function view(
  changes: Partial<WebhookStamp>,
  known: WebhookKnown,
  running: boolean,
): WebhookCardView {
  return webhookCardView({
    stamp: stamp(changes),
    known,
    running,
    allowing: false,
  });
}

/** The heading and the body, with what each body carries. */
function drawn({ heading, body }: WebhookCardView): string {
  switch (body.kind) {
    case "ask":
      return `${heading} | ask${body.always ? " with always" : ""}`;
    case "ask-resume":
      return `${heading} | ask-resume ${body.webhook === null ? "without a version" : body.webhook.updatedAt}`;
    case "failed":
      return `${heading} | failed ${body.reason ?? "without a reason"}`;
    case "live":
      return `${heading} | live ${body.webhook.state}`;
    default:
      return `${heading} | ${body.kind}`;
  }
}

const AT = ALERTS.updatedAt;
const ADD = "Add webhook";
const ADDED = "Webhook added";
const SHOWN = "Webhook";
const RESUME = "Resume webhook";
const GONE_HEADING = "Webhook removed";

interface Row {
  readonly kind: WebhookStamp["kind"];
  readonly state: WebhookStamp["state"];
  readonly unknown: string;
  readonly gone: string;
  readonly found: string;
}

/** What a stamp that has not been carried out says while the list lacks it. */
function open(
  kind: WebhookStamp["kind"],
  state: WebhookStamp["state"],
  body: string,
  foundHeading: string,
): Row {
  const said = `${ADD} | ${body}`;
  return {
    kind,
    state,
    unknown: said,
    gone: said,
    found: `${foundHeading} | live paused`,
  };
}

function carriedOut(kind: WebhookStamp["kind"], heading: string): Row {
  return {
    kind,
    state: "done",
    unknown: `${heading} | kept`,
    gone: `${GONE_HEADING} | removed`,
    found: `${heading} | live paused`,
  };
}

const ROWS: ReadonlyArray<Row> = [
  open("ask", "waiting", "ask with always", ADDED),
  open("ask", "adding", "failed without a reason", ADDED),
  open("ask", "failed", "failed no connection", ADDED),
  open("ask", "dismissed", "dismissed", ADDED),
  carriedOut("ask", ADDED),
  open("no-key", "waiting", "ask", ADDED),
  open("no-key", "adding", "failed without a reason", ADDED),
  open("no-key", "failed", "failed no connection", ADDED),
  open("no-key", "dismissed", "dismissed", ADDED),
  carriedOut("no-key", ADDED),
  open("added", "waiting", "ask with always", ADDED),
  open("added", "adding", "failed without a reason", ADDED),
  open("added", "failed", "failed no connection", ADDED),
  open("added", "dismissed", "dismissed", ADDED),
  carriedOut("added", ADDED),
  open("shown", "waiting", "ask with always", SHOWN),
  open("shown", "adding", "failed without a reason", SHOWN),
  open("shown", "failed", "failed no connection", SHOWN),
  open("shown", "dismissed", "dismissed", SHOWN),
  carriedOut("shown", SHOWN),
  ...(["waiting", "adding", "failed"] as const).map((state) => ({
    kind: "resume" as const,
    state,
    unknown: `${RESUME} | ask-resume without a version`,
    gone: `${GONE_HEADING} | removed`,
    found: `${RESUME} | ask-resume ${AT}`,
  })),
  {
    kind: "resume",
    state: "done",
    unknown: `${RESUME} | resumed`,
    gone: `${RESUME} | resumed`,
    found: `${RESUME} | resumed`,
  },
  {
    kind: "resume",
    state: "dismissed",
    unknown: `${RESUME} | dismissed`,
    gone: `${RESUME} | dismissed`,
    found: `${RESUME} | dismissed`,
  },
];

describe("webhookCardView", () => {
  it.each(ROWS)(
    "draws a $kind stamp that is $state by what the list says",
    ({ kind, state, unknown, gone, found }) => {
      const changes = {
        kind,
        state,
        reason: state === "failed" ? "no connection" : null,
      };

      expect(
        [UNKNOWN, GONE, PAUSED].map((known) =>
          drawn(view(changes, known, false)),
        ),
      ).toEqual([unknown, gone, found]);
    },
  );

  it("reads a paused webhook's resume card as resumed once the list has it active", () => {
    expect(drawn(view({ kind: "resume" }, ACTIVE, false))).toBe(
      `${RESUME} | resumed`,
    );
  });

  it("asks to resume, with no version, while the list was read before the card", () => {
    const earlier: WebhookKnown = {
      kind: "found",
      webhook: ALERTS,
      current: false,
    };

    expect(view({ kind: "resume" }, earlier, false).body).toEqual({
      kind: "ask-resume",
      webhook: null,
    });
  });

  it.each([true, false])(
    "says it adds only for a person's Allow, with the bot's call running: %s",
    (running) => {
      const adding = stamp({ state: "adding" });

      expect(
        webhookCardView({
          stamp: adding,
          known: UNKNOWN,
          running,
          allowing: true,
        }).body,
      ).toEqual({ kind: "adding" });
    },
  );

  it("prepares while the bot's own call runs", () => {
    expect(view({ state: "adding" }, UNKNOWN, true).body).toEqual({
      kind: "preparing",
    });
  });

  it("takes the name, instruction and receiver from the list once it answers", () => {
    const renamed: WebhookKnown = {
      kind: "found",
      current: true,
      webhook: {
        ...ALERTS,
        name: "Renamed",
        instruction: "New words.",
        receiverChatId: "listed-chat",
      },
    };

    expect(view({ state: "done" }, UNKNOWN, false)).toMatchObject({
      name: "Stamped name",
      instruction: "Stamped instruction.",
      receiverChatId: "stamped-chat",
    });
    expect(view({ state: "done" }, renamed, false)).toMatchObject({
      name: "Renamed",
      instruction: "New words.",
      receiverChatId: "listed-chat",
    });
  });

  it("has no instruction line for a cleared instruction", () => {
    const cleared: WebhookKnown = {
      kind: "found",
      current: true,
      webhook: { ...ALERTS, instruction: "" },
    };

    expect(view({}, cleared, false).instruction).toBeNull();
  });

  it("names no receiver for a removed webhook", () => {
    expect(view({ state: "done" }, GONE, false).receiverChatId).toBeNull();
  });

  it.each([
    { state: "waiting", known: UNKNOWN, noKeyLine: true },
    { state: "dismissed", known: UNKNOWN, noKeyLine: true },
    { state: "failed", known: UNKNOWN, noKeyLine: true },
    { state: "waiting", known: ACTIVE, noKeyLine: false },
    { state: "done", known: UNKNOWN, noKeyLine: false },
    { state: "done", known: GONE, noKeyLine: false },
  ] as const)(
    "says the address alone starts the bot: $noKeyLine for a $state card",
    ({ state, known, noKeyLine }) => {
      expect(view({ kind: "no-key", state }, known, false).noKeyLine).toBe(
        noKeyLine,
      );
    },
  );

  it("says nothing about a missing key on a card that has one", () => {
    expect(view({ kind: "ask" }, UNKNOWN, false).noKeyLine).toBe(false);
  });
});

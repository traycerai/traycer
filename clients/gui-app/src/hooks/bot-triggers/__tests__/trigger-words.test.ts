import { describe, expect, it } from "vitest";
import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import { PUSH_WITH_MENTION_DESCRIPTOR } from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { LINEAR_EVENTS } from "@/components/task-bots/bot-triggers/__tests__/linear-trigger-test-support";
import { SENTRY_EVENTS } from "@/components/task-bots/bot-triggers/__tests__/sentry-trigger-test-support";
import { triggerLines } from "@/hooks/bot-triggers/trigger-words";

interface LineCase {
  readonly name: string;
  readonly provider: ConnectorBindingDetails["provider"];
  readonly descriptor: ConnectorBindingSchema;
  readonly place: string;
  readonly triggers: ConnectorBindingDetails["triggers"];
  readonly listed: Readonly<Record<string, string>>;
  readonly expected: readonly string[];
}

const CASES: readonly LineCase[] = [
  {
    name: "one event with its filter",
    provider: "sentry",
    descriptor: SENTRY_EVENTS,
    place: "Inbox",
    triggers: [
      { kind: "issue.created", parameters: { levels: ["fatal", "error"] } },
    ],
    listed: {},
    expected: ["Inbox · Issue created", "Fatal, Error"],
  },
  {
    name: "two events that share the same filter on one line",
    provider: "sentry",
    descriptor: SENTRY_EVENTS,
    place: "Inbox",
    triggers: [
      { kind: "issue.created", parameters: { levels: ["fatal"] } },
      { kind: "issue.regressed", parameters: { levels: ["fatal"] } },
    ],
    listed: {},
    expected: ["Inbox · Issue created, Issue regressed", "Fatal"],
  },
  {
    name: "two events with different filters on a line each",
    provider: "sentry",
    descriptor: SENTRY_EVENTS,
    place: "Inbox",
    triggers: [
      { kind: "issue.created", parameters: { levels: ["fatal"] } },
      { kind: "issue.regressed", parameters: { levels: ["error"] } },
    ],
    listed: {},
    expected: ["Inbox", "Issue created · Fatal", "Issue regressed · Error"],
  },
  {
    name: "all levels chosen as All levels",
    provider: "sentry",
    descriptor: SENTRY_EVENTS,
    place: "All projects",
    triggers: [
      {
        kind: "issue.created",
        parameters: {
          levels: ["fatal", "error", "warning", "info", "debug"],
        },
      },
    ],
    listed: {},
    expected: ["All projects · Issue created", "All levels"],
  },
  {
    name: "an unknown level kept as stored",
    provider: "sentry",
    descriptor: SENTRY_EVENTS,
    place: "Inbox",
    triggers: [
      { kind: "issue.created", parameters: { levels: ["fatal", "critical"] } },
    ],
    listed: {},
    expected: ["Inbox · Issue created", "Fatal, critical"],
  },
  {
    name: "an event the app does not know",
    provider: "sentry",
    descriptor: SENTRY_EVENTS,
    place: "Inbox",
    triggers: [{ kind: "issue.archived", parameters: { levels: ["fatal"] } }],
    listed: {},
    expected: ["Inbox · issue.archived"],
  },
  {
    name: "a listed filter whose name cannot be read",
    provider: "sentry",
    descriptor: SENTRY_EVENTS,
    place: "Inbox",
    triggers: [{ kind: "alert.triggered", parameters: { rules: ["id:99"] } }],
    listed: {},
    expected: ["Inbox · Alert triggered"],
  },
  {
    name: "a readable listed filter beside an unreadable one, skipping mentions",
    provider: "linear",
    descriptor: PUSH_WITH_MENTION_DESCRIPTOR,
    place: "Repo One",
    triggers: [
      { kind: "mention", parameters: {} },
      { kind: "push", parameters: { branch: "main" } },
    ],
    listed: {},
    expected: ["Repo One · Push", "Branch: main"],
  },
  {
    name: "the names of the statuses without what Traycer filled in",
    provider: "linear",
    descriptor: LINEAR_EVENTS,
    place: "All teams",
    triggers: [
      {
        kind: "issue_status_changed",
        parameters: {
          statusNames: ["In Review", "Done"],
          stateIds: ["s-1", "s-2"],
          stateTypes: ["started", "completed"],
        },
      },
    ],
    listed: { "In Review": "In Review", Done: "Done" },
    expected: ["All teams · Issue status changed", "In Review, Done"],
  },
  {
    name: "no status chosen as Any status",
    provider: "linear",
    descriptor: LINEAR_EVENTS,
    place: "All teams",
    triggers: [{ kind: "issue_status_changed", parameters: {} }],
    listed: {},
    expected: ["All teams · Issue status changed", "Any status"],
  },
  {
    name: "a trigger from before statuses had names by its state type",
    provider: "linear",
    descriptor: LINEAR_EVENTS,
    place: "All teams",
    triggers: [
      {
        kind: "issue_status_changed",
        parameters: { stateTypes: ["completed"] },
      },
    ],
    listed: {},
    expected: ["All teams · Issue status changed", "State type: completed"],
  },
];

describe("triggerLines", () => {
  it.each(CASES)(
    "formats $name",
    ({ provider, descriptor, place, triggers, listed, expected }) => {
      expect(
        triggerLines({
          binding: { provider, triggers },
          descriptor,
          place,
          listedName: (entry) =>
            Object.hasOwn(listed, entry) ? listed[entry] : null,
        }),
      ).toEqual(expected);
    },
  );
});

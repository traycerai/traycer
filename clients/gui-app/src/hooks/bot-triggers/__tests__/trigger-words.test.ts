import { describe, expect, it } from "vitest";
import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import { PUSH_WITH_MENTION_DESCRIPTOR } from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { LINEAR_EVENTS } from "@/components/task-bots/bot-triggers/__tests__/linear-trigger-test-support";
import { JIRA_EVENTS } from "@/components/task-bots/bot-triggers/__tests__/jira-trigger-test-support";
import { SENTRY_EVENTS } from "@/components/task-bots/bot-triggers/__tests__/sentry-trigger-test-support";
import {
  proposedFilterWords,
  triggerLines,
} from "@/hooks/bot-triggers/trigger-words";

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
    name: "a listed filter whose name is not known",
    provider: "sentry",
    descriptor: SENTRY_EVENTS,
    place: "Inbox",
    triggers: [{ kind: "alert.triggered", parameters: { rules: ["id:99"] } }],
    listed: {},
    expected: ["Inbox · Alert triggered", "Rule 99"],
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
        kind: "issue.status_changed",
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
    triggers: [{ kind: "issue.status_changed", parameters: {} }],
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
        kind: "issue.status_changed",
        parameters: { stateTypes: ["completed"] },
      },
    ],
    listed: {},
    expected: ["All teams · Issue status changed", "State type: completed"],
  },
  {
    name: "Jira's events, each leading into its own names",
    provider: "jira",
    descriptor: JIRA_EVENTS,
    place: "All projects",
    triggers: [
      { kind: "issue.created", parameters: {} },
      {
        kind: "issue.assigned",
        parameters: { assigneeAccountIds: ["5b10-dana"] },
      },
      { kind: "issue.transitioned", parameters: { toStatuses: ["Done"] } },
    ],
    listed: { "5b10-dana": "Dana Lee", Done: "Done" },
    expected: [
      "All projects · New issues, Issues assigned to Dana Lee, Issues moved to Done",
    ],
  },
  {
    name: "Jira's events limited to nobody and no status",
    provider: "jira",
    descriptor: JIRA_EVENTS,
    place: "All projects",
    triggers: [
      { kind: "issue.assigned", parameters: {} },
      { kind: "issue.transitioned", parameters: {} },
    ],
    listed: {},
    expected: [
      "All projects · Issues assigned to anyone, Issues moved to any status",
    ],
  },
  {
    name: "Jira's people without names, counted and never by account id",
    provider: "jira",
    descriptor: JIRA_EVENTS,
    place: "All projects",
    triggers: [
      {
        kind: "issue.assigned",
        parameters: { assigneeAccountIds: ["5b10-dana", "5b10-sam"] },
      },
    ],
    listed: {},
    expected: ["All projects · Issues assigned to 2 people"],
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

describe("proposedFilterWords", () => {
  it.each<{
    readonly kind: string;
    readonly parameters: LineCase["triggers"][number]["parameters"];
    readonly listed: LineCase["listed"];
    readonly expected: readonly string[];
  }>([
    {
      kind: "issue.created",
      parameters: { levels: ["fatal"] },
      listed: {},
      expected: ["Fatal"],
    },
    {
      kind: "issue.created",
      parameters: { levels: ["fatal", "error"] },
      listed: {},
      expected: ["Fatal, Error"],
    },
    {
      kind: "issue.created",
      parameters: { levels: ["fatal", "error", "warning", "info", "debug"] },
      listed: {},
      expected: ["All levels"],
    },
    {
      kind: "issue.created",
      parameters: {},
      listed: {},
      expected: ["All levels"],
    },
    {
      kind: "issue.regressed",
      parameters: { levels: [] },
      listed: {},
      expected: ["All levels"],
    },
    {
      kind: "alert.triggered",
      parameters: { rules: ["id:7:Checkout error spike"] },
      listed: { "id:7:Checkout error spike": "Checkout error spike" },
      expected: ["Checkout error spike"],
    },
    {
      kind: "alert.triggered",
      parameters: { rules: ["id:7:Checkout error spike", "id:9"] },
      listed: { "id:7:Checkout error spike": "Checkout error spike" },
      expected: ["Checkout error spike, Rule 9"],
    },
    {
      kind: "alert.triggered",
      parameters: { rules: "Checkout error spike" },
      listed: {},
      expected: ["Checkout error spike"],
    },
    {
      kind: "issue.created",
      parameters: { levels: "fatal" },
      listed: {},
      expected: ["Fatal"],
    },
    {
      kind: "issue.created",
      parameters: { levels: ["FATAL", "fatal", "Error"] },
      listed: {},
      expected: ["Fatal, Error"],
    },
    {
      kind: "alert.triggered",
      parameters: {},
      listed: {},
      expected: ["Any rule"],
    },
    { kind: "issue.resolved", parameters: {}, listed: {}, expected: [] },
  ])(
    "says a Sentry $kind rule with $parameters as the trigger list does",
    ({ kind, parameters, listed, expected }) => {
      const words = proposedFilterWords("sentry", { kind, parameters });
      const lines = triggerLines({
        binding: { provider: "sentry", triggers: [{ kind, parameters }] },
        descriptor: SENTRY_EVENTS,
        place: "Inbox",
        listedName: (entry) =>
          Object.hasOwn(listed, entry) ? listed[entry] : null,
      });

      expect(words).toEqual(expected);
      // The list's first line is the place and the event.
      expect(lines.slice(1).join(" · ")).toBe(words.join(" · "));
    },
  );

  it.each<{
    readonly parameters: LineCase["triggers"][number]["parameters"];
    readonly expected: readonly string[];
  }>([
    { parameters: {}, expected: ["Any status"] },
    { parameters: { statusNames: ["In Review"] }, expected: ["In Review"] },
    {
      parameters: { stateTypes: ["completed"] },
      expected: ["State type: completed"],
    },
  ])(
    "says a Linear status rule with $parameters",
    ({ parameters, expected }) => {
      expect(
        proposedFilterWords("linear", {
          kind: "issue.status_changed",
          parameters,
        }),
      ).toEqual(expected);
    },
  );

  it("says Jira's filters by status name, and counts people it can't name", () => {
    expect(
      proposedFilterWords("jira", {
        kind: "issue.transitioned",
        parameters: { toStatuses: ["In Review", "Done"] },
      }),
    ).toEqual(["New status: In Review, Done"]);
    expect(
      proposedFilterWords("jira", {
        kind: "issue.assigned",
        parameters: { assigneeAccountIds: ["acc-1", "acc-2"] },
      }),
    ).toEqual(["Assignee: 2 people"]);
    expect(
      proposedFilterWords("jira", { kind: "issue.assigned", parameters: {} }),
    ).toEqual(["Anyone"]);
  });

  it("says typed filters under their keys as words", () => {
    expect(
      proposedFilterWords("linear", {
        kind: "issue_updated",
        parameters: {
          toStatuses: ["In Review"],
          assigneeAccountIds: ["acc-1", "acc-2"],
          issuePriority: "High",
        },
      }),
    ).toEqual([
      "New status: In Review",
      "Assignee: acc-1, acc-2",
      "Issue priority: High",
    ]);
  });

  it("says the filter of a service the app does not know", () => {
    expect(
      proposedFilterWords(null, {
        kind: "thing.happened",
        parameters: { customField: ["x"] },
      }),
    ).toEqual(["Custom field: x"]);
  });
});

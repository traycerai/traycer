import { describe, expect, it } from "vitest";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import { slackService } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  slackRemovalLine,
  slackRowState,
  type SlackRowFacts,
} from "../slack-row-model";

const NONE: SlackAppState = { state: "none", refusal: null };
const CREATING: SlackAppState = { state: "creating", installKey: "K" };
const WAITING: SlackAppState = { state: "waiting", installKey: "K" };
const INSTALL: SlackAppState = {
  state: "install",
  installKey: "K",
  url: "https://slack.com/oauth",
};
const IN_SLACK: SlackAppState = {
  state: "connected",
  installKey: "K",
  name: "Triage Bot",
  openUrl: "https://slack.com/app_redirect",
};

const ATTEMPT: ReturnView = {
  github: false,
  key: "slack",
  name: "Slack",
  catalogueId: "slack",
  phase: 1,
  state: { kind: "waiting", copied: false },
  busy: false,
  doing: null,
  failure: null,
  browserFailed: false,
  second: false,
  cancelling: false,
  exhausted: false,
  copyLimit: false,
  line: null,
  workspace: null,
  approvedPlace: null,
  askers: [],
  bots: [],
  discordInstall: null,
  discord: null,
  teamsApproval: null,
};

function failedAttempt(code: string): ReturnView {
  return {
    ...ATTEMPT,
    state: { kind: "failed" },
    failure: { code, reason: null, approvalUrl: null },
  };
}

const FACTS: SlackRowFacts = {
  botName: "Reviewer",
  canEdit: true,
  app: NONE,
  readFailed: false,
  service: null,
  refusal: null,
  failed: null,
  holder: null,
  attempt: null,
  away: false,
  asked: false,
  noPage: null,
  pressFailed: false,
};

function service(facts: Partial<ChatService>): ChatService {
  return slackService(facts);
}

function waitingFor(
  wait: "workspace" | "bot" | "first_bot",
  more: Partial<NonNullable<ChatService["waiting"]>>,
): ChatService {
  return service({
    waiting: { for: wait, turnedDown: false, ...more },
  });
}

/** The row in one line: its words, its buttons, its ✕ and its "⋯". */
function drawn(facts: Partial<SlackRowFacts>): string | null {
  const state = slackRowState({ ...FACTS, ...facts });
  if (state === null) return null;
  const { status, buttons, leave, menu } = state;
  return [
    `${status.text}${status.detail ?? ""}`,
    buttons.map(({ label }) => label).join(", "),
    leave ?? "",
    menu ?? "",
  ].join(" | ");
}

describe("slackRowState", () => {
  it.each<[string, Partial<SlackRowFacts>, string | null]>([
    ["out of Slack with nothing to say", {}, null],
    ["the first read out", { app: undefined }, "Loading |  |  | "],
    [
      "a failed first read",
      { app: undefined, readFailed: true },
      "Couldn't load Slack. | Retry |  | ",
    ],
    [
      "in Slack",
      { app: IN_SLACK },
      "@Triage Bot | Open in Slack |  | in_slack",
    ],
    [
      "in Slack, everything in one channel",
      { app: IN_SLACK, service: service({ everything: ["#general"] }) },
      "@Triage Bot · everything in #general | Open in Slack |  | in_slack",
    ],
    [
      "in Slack, everything in two",
      { app: IN_SLACK, service: service({ everything: ["#a", "#b"] }) },
      "@Triage Bot · everything in 2 channels | Open in Slack |  | in_slack",
    ],
    [
      "permissions refused",
      { app: IN_SLACK, service: service({ permissions: "refused" }) },
      "Needs new permissions in Slack | Allow new permissions |  | in_slack",
    ],
    [
      "permissions to request",
      { app: IN_SLACK, service: service({ permissions: "needs_request" }) },
      "Needs new permissions in Slack | Request new permissions |  | in_slack",
    ],
    [
      "permissions requested",
      { app: IN_SLACK, service: service({ permissions: "requested" }) },
      "@Triage Bot · permissions waiting for approval | Open in Slack |  | in_slack",
    ],
    [
      "Slack pausing messages",
      {
        app: IN_SLACK,
        service: service({ pausedSince: "2026-12-12T08:00:00.000Z" }),
      },
      "Slack is pausing messages to Acme's bots. | Open in Slack |  | in_slack",
    ],
    [
      "a failed removal",
      { app: IN_SLACK, failed: "disconnect" },
      "Couldn't remove it. Try again. | Open in Slack |  | in_slack",
    ],
    [
      "a failed permissions press",
      {
        app: IN_SLACK,
        service: service({ permissions: "refused" }),
        pressFailed: true,
      },
      "Couldn't ask Slack. Try again. | Allow new permissions |  | in_slack",
    ],
    [
      "a failed permissions press once settled",
      { app: IN_SLACK, pressFailed: true },
      "@Triage Bot | Open in Slack |  | in_slack",
    ],
    [
      "in Slack for a person who only looks",
      {
        app: IN_SLACK,
        canEdit: false,
      },
      "@Triage Bot | Open in Slack |  | ",
    ],
    [
      "permissions refused, for a person who only looks",
      {
        app: IN_SLACK,
        canEdit: false,
        service: service({ permissions: "refused" }),
      },
      "Needs new permissions in Slack | Open in Slack |  | ",
    ],
    [
      "new permissions that were turned down",
      {
        app: IN_SLACK,
        service: service({
          permissions: "needs_request",
          permissionsTurnedDown: true,
          requestText: "Please approve",
        }),
      },
      "A Slack admin turned down the new permissions. | Copy request, Try again |  | in_slack",
    ],
    [
      "new permissions turned down, without the right to change connectors",
      {
        app: IN_SLACK,
        service: service({
          canEdit: false,
          permissions: "needs_request",
          permissionsTurnedDown: true,
          requestText: "Please approve",
        }),
      },
      "A Slack admin turned down the new permissions. | Copy request, Open in Slack |  | ",
    ],
    ["being added", { app: CREATING }, "Adding @Reviewer |  | Cancel | "],
    ["a Connect out", { holder: "connect" }, "Adding @Reviewer |  | Cancel | "],
    [
      "a Cancel that failed while the app is made",
      { app: CREATING, failed: "disconnect" },
      "Couldn't cancel. Try again. |  | Cancel | ",
    ],
    [
      "Slack's page under way",
      { holder: "sign_in" },
      "Waiting for Slack |  | Cancel | ",
    ],
    [
      "a browser trip",
      { attempt: ATTEMPT },
      "Finish connecting in your browser |  | Cancel | ",
    ],
    [
      "a trip that failed and can be tried again",
      { attempt: failedAttempt("connector_access_denied") },
      "Couldn't connect. | Try again | Dismiss | ",
    ],
    [
      "a trip that another press cannot fix",
      { attempt: failedAttempt("unauthorized") },
      "Sign in to Traycer |  | Dismiss | ",
    ],
    [
      "an organisation-wide install, from the trip",
      { attempt: failedAttempt("connector_organisation_install") },
      "This Slack is part of an organisation-wide install, which isn't supported. |  | Dismiss | ",
    ],
    [
      "an organisation-wide install, from the server",
      { service: service({ organisationWide: true }) },
      "This Slack is part of an organisation-wide install, which isn't supported. |  | Dismiss | ",
    ],
    [
      "a press that failed on a workspace wait",
      {
        app: WAITING,
        service: service({
          requestText: "Please approve",
          waiting: { for: "workspace", turnedDown: false },
        }),
        pressFailed: true,
      },
      "Couldn't update Slack. Try again. | Copy request, Finish in Slack | Cancel | turned_down",
    ],
    [
      "a trip that could not start",
      { noPage: "add" },
      "Couldn't connect. | Try again | Dismiss | ",
    ],
    [
      "a Finish in Slack trip that could not start",
      {
        app: WAITING,
        service: service({
          requestText: "Please approve",
          waiting: { for: "workspace", turnedDown: false },
        }),
        noPage: "finish",
      },
      "Couldn't connect. Try again. | Copy request, Finish in Slack | Dismiss | turned_down",
    ],
    [
      "an expired trip on a workspace wait still shows the wait",
      {
        attempt: failedAttempt("connector_state_expired"),
        service: waitingFor("workspace", {}),
        noPage: "finish",
      },
      "Waiting for approval | Finish in Slack | Cancel | turned_down",
    ],
    [
      "waiting for admins",
      { app: WAITING },
      "Waiting for approval |  | Cancel | ",
    ],
    [
      "waiting for the workspace's admins",
      {
        app: WAITING,
        service: service({
          requestText: "Please approve",
          waiting: { for: "workspace", turnedDown: false },
        }),
      },
      "Waiting for approval | Copy request, Finish in Slack | Cancel | turned_down",
    ],
    [
      "an open trip while the person is on Slack's page",
      {
        away: true,
        attempt: ATTEMPT,
        service: service({
          requestText: "Please approve",
          waiting: { for: "workspace", turnedDown: false },
        }),
      },
      "Finish connecting in your browser |  | Cancel | ",
    ],
    [
      "an open trip with its link copied, once the person is back",
      {
        attempt: { ...ATTEMPT, state: { kind: "waiting", copied: true } },
        service: waitingFor("workspace", {}),
      },
      "Waiting for approval · Link copied | Finish in Slack | Cancel | turned_down",
    ],
    [
      "waiting on the first bot",
      { service: waitingFor("first_bot", {}) },
      "Waiting for approval of @Reviewer |  | Cancel | ",
    ],
    [
      "waiting where they approve every bot",
      { service: waitingFor("bot", {}) },
      "Waiting for approval |  | Cancel | ",
    ],
    [
      "turned down",
      { service: waitingFor("workspace", { turnedDown: true }) },
      "A Slack admin turned this down. | Try again | Dismiss | ",
    ],
    [
      "made, not installed",
      { app: INSTALL },
      "Not in Slack yet | Install in Slack | Dismiss | ",
    ],
    [
      "a failed Connect",
      { failed: "connect" },
      "Couldn't connect. | Try again | Dismiss | ",
    ],
    [
      "a failed Connect over an older refusal",
      { failed: "connect", refusal: "admin_denied" },
      "Couldn't connect. | Try again | Dismiss | ",
    ],
    [
      "a name not in Latin letters",
      { refusal: "name_needs_latin" },
      "Slack needs a name in Latin letters. | Rename | Dismiss | ",
    ],
    [
      "a reserved name",
      { refusal: "name_reserved" },
      "Slack doesn't allow this name. | Rename | Dismiss | ",
    ],
    [
      "an admin's no",
      { refusal: "admin_denied" },
      "A Slack admin turned this down. | Try again | Dismiss | ",
    ],
    [
      "the app limit",
      { refusal: "app_limit" },
      "This workspace has reached Slack's app limit. | Manage apps in Slack | Dismiss | ",
    ],
    [
      "a guest",
      { refusal: "guest" },
      "A Slack guest can't do this. |  | Dismiss | ",
    ],
    [
      "removed in Slack",
      { service: service({ removed: true }) },
      "Removed in Slack · comes back with no channels | Add again | Dismiss | ",
    ],
    [
      "removed, then refused",
      { service: service({ removed: true }), refusal: "name_needs_latin" },
      "Slack needs a name in Latin letters. | Rename | Dismiss | ",
    ],
    [
      "removed, then a failed Add again",
      { service: service({ removed: true }), failed: "connect" },
      "Couldn't connect. | Try again | Dismiss | ",
    ],
    [
      "somebody else has to connect Slack",
      {
        asked: true,
        service: service({ whoCanConnect: "Sam", requestText: "Please" }),
      },
      "Sam can connect Slack | Copy request | Dismiss | ",
    ],
    [
      "Slack has to be connected again",
      { asked: true, service: service({ reconnect: true }) },
      "Not in Slack yet | Connect Slack again | Dismiss | ",
    ],
    [
      "Add again where somebody else has to connect Slack",
      {
        asked: true,
        service: service({
          removed: true,
          whoCanConnect: "Dana Reed",
          requestText: "Please",
        }),
      },
      "Dana Reed can connect Slack | Copy request | Dismiss | ",
    ],
    [
      "Try again where Slack has to be connected again",
      {
        asked: true,
        refusal: "admin_denied",
        service: service({ reconnect: true }),
      },
      "Not in Slack yet | Connect Slack again | Dismiss | ",
    ],
    [
      "a wait, for a person who only looks",
      { app: WAITING, canEdit: false },
      "Waiting for approval |  |  | ",
    ],
    [
      "out of Slack, not pressed, without the right to change connectors",
      { service: service({ canEdit: false, removed: true }) },
      null,
    ],
    [
      "who can let a person add it",
      {
        asked: true,
        service: service({
          canEdit: false,
          whoCanConnect: "Dana Reed",
          requestText: "Please",
        }),
      },
      "Dana Reed can let you add it to Slack. | Copy request | Dismiss | ",
    ],
    [
      "nobody named to let a person add it",
      {
        asked: true,
        service: service({ canEdit: false, requestText: "Please" }),
      },
      "Ask a team admin to let you add it to Slack. | Copy request | Dismiss | ",
    ],
    [
      "who can connect Slack, without the right, where none is connected",
      {
        asked: true,
        service: service({
          canEdit: false,
          account: null,
          whoCanConnect: "Dana Reed",
          requestText: "Please",
        }),
      },
      "Dana Reed can connect Slack | Copy request | Dismiss | ",
    ],
    [
      "who can connect Slack, without the right, where it must be connected again",
      {
        asked: true,
        service: service({
          canEdit: false,
          reconnect: true,
          whoCanConnect: "Dana Reed",
          requestText: "Please",
        }),
      },
      "Dana Reed can connect Slack | Copy request | Dismiss | ",
    ],
    [
      "a wait, without the right to change connectors",
      {
        app: WAITING,
        service: service({
          canEdit: false,
          requestText: "Please approve",
          waiting: { for: "workspace", turnedDown: false },
        }),
      },
      "Waiting for approval | Copy request |  | ",
    ],
    [
      "turned down, without the right to change connectors",
      {
        service: service({
          canEdit: false,
          requestText: "Please approve",
          waiting: { for: "workspace", turnedDown: true },
        }),
      },
      "A Slack admin turned this down. | Copy request |  | ",
    ],
    [
      "new permissions, without the right to change connectors",
      {
        app: IN_SLACK,
        service: service({ canEdit: false, permissions: "refused" }),
      },
      "Needs new permissions in Slack | Open in Slack |  | ",
    ],
  ])("draws %s", (_name, facts, row) => {
    expect(drawn(facts)).toBe(row);
  });

  it("draws a paused workspace as needing attention", () => {
    const state = slackRowState({
      ...FACTS,
      app: IN_SLACK,
      service: service({ pausedSince: "2026-12-12T08:00:00.000Z" }),
    });

    expect(state?.status.tone).toBe("attention");
  });

  it("keeps the open trip's ways on once the person is back without an answer", () => {
    const facts: SlackRowFacts = {
      ...FACTS,
      attempt: ATTEMPT,
      service: service({
        requestText: "Please approve",
        waiting: { for: "workspace", turnedDown: false },
      }),
    };

    expect(drawn(facts)).toBe(
      "Waiting for approval | Copy request, Finish in Slack | Cancel | turned_down",
    );
    expect(slackRowState(facts)?.attempt).toBe(ATTEMPT);
  });

  it("shows the wait, not the trip, when the trip ran out while its press still holds", () => {
    const facts: SlackRowFacts = {
      ...FACTS,
      holder: "sign_in",
      attempt: failedAttempt("connector_state_expired"),
      service: waitingFor("workspace", {}),
    };

    expect(drawn(facts)).toBe(
      "Waiting for approval | Finish in Slack | Cancel | turned_down",
    );
    expect(slackRowState(facts)?.attempt).toBeNull();
  });
});

describe("what removing from Slack costs", () => {
  it.each<[string, ChatService | null, string]>([
    ["no server facts", null, "Added again, it starts with no channels."],
    [
      "one channel",
      service({ channels: 1 }),
      "It leaves 1 channel. Added again, it starts with no channels.",
    ],
    [
      "one channel it watches",
      service({ channels: 3, everything: ["#general"] }),
      "It leaves 3 channels and stops watching #general. Added again, it starts with no channels.",
    ],
    [
      "several it watches",
      service({ channels: 3, everything: ["#a", "#b"] }),
      "It leaves 3 channels and stops watching 2 of them. Added again, it starts with no channels.",
    ],
  ])("says so with %s", (_name, facts, line) => {
    expect(slackRemovalLine(facts)).toBe(line);
  });
});

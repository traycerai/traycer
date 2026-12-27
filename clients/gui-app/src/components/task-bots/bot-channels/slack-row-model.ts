import { ATTEMPT_TONES } from "./attempt-tones";
import { placeName } from "./listening/listening-names";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import type {
  SlackAppRefusal,
  SlackAppState,
} from "@traycer/protocol/environment/connector-slack-app";
import {
  CONNECTOR_LIST_COPY,
  connectorFailureLine,
} from "@traycer/protocol/environment/connector-list";
import {
  attemptPhase,
  attemptStatus,
} from "@/components/settings/environment/connector-attempt-status";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import type { BotSlackApp } from "@/hooks/bot-connectors/use-bot-slack-app";
import type { ServiceRowStatus } from "./service-row";

export type SlackRowPress =
  | "add"
  | "finish"
  | "connect_again"
  | "copy_request"
  | "rename"
  | "manage_apps"
  | "install"
  | "permissions"
  | "open"
  | "read_again";

interface SlackRowButton {
  readonly press: SlackRowPress;
  readonly label: string;
  /** The step that brings the bot into Slack, or keeps it working there. */
  readonly next: boolean;
  /** Opens Slack. */
  readonly external: boolean;
}

/** How a bot stands with Slack in one line, and what can be done about it. */
export interface SlackRowState {
  readonly status: ServiceRowStatus;
  readonly buttons: readonly SlackRowButton[];
  /** The browser trip that is under way, with its own ways back. */
  readonly attempt: ReturnView | null;
  readonly menu: "in_slack" | "turned_down" | null;
  /** What ✕ does. Null where there is nothing to end or clear. */
  readonly leave: "Cancel" | "Dismiss" | null;
}

export interface SlackRowFacts {
  readonly botName: string;
  readonly canEdit: boolean;
  readonly app: SlackAppState | undefined;
  readonly readFailed: boolean;
  /** Null when this server doesn't say more than the app's own state. */
  readonly service: ChatService | null;
  readonly refusal: SlackAppRefusal | null;
  readonly failed: BotSlackApp["failed"];
  readonly holder: BotSlackApp["holder"];
  /** An attempt that belongs to this bot. */
  readonly attempt: ReturnView | null;
  /** The person is still on Slack's page, which the last press opened. */
  readonly away: boolean;
  /** The person pressed Slack, and somebody has to connect it first. */
  readonly asked: boolean;
  /** The press for which Slack's page could not be opened. */
  readonly noPage: "add" | "finish" | null;
  /** "It was turned down", ✕ or the permissions press did not go through. */
  readonly pressFailed: boolean;
}

function button(
  press: SlackRowPress,
  label: string,
  look: "next" | "other" | "next_in_slack" | "other_in_slack",
): SlackRowButton {
  return {
    press,
    label,
    next: look === "next" || look === "next_in_slack",
    external: look === "next_in_slack" || look === "other_in_slack",
  };
}

const TRY_AGAIN = button("add", "Try again", "next");
const RENAME = button("rename", "Rename", "next");
const OPEN = button("open", "Open in Slack", "other_in_slack");
const CONNECT_AGAIN = button(
  "connect_again",
  "Connect Slack again",
  "next_in_slack",
);

function row(
  status: ServiceRowStatus,
  buttons: SlackRowState["buttons"],
  leave: SlackRowState["leave"],
): SlackRowState {
  return { status, buttons, leave, attempt: null, menu: null };
}

const plain = (text: string): ServiceRowStatus => ({ text, tone: "plain" });
const waiting = (text: string): ServiceRowStatus => ({ text, tone: "waiting" });
const failed = (text: string): ServiceRowStatus => ({ text, tone: "failed" });

function copyRequest(service: ChatService | null): SlackRowButton[] {
  return service === null || service.requestText === null
    ? []
    : [button("copy_request", "Copy request", "next")];
}

const COULD_NOT_CONNECT = row(
  failed("Couldn't connect."),
  [TRY_AGAIN],
  "Dismiss",
);
const REMOVED_IN_SLACK = row(
  plain("Removed in Slack · comes back with no channels"),
  [button("add", "Add again", "next")],
  "Dismiss",
);
const ORGANISATION_WIDE = row(
  failed(
    "This Slack is part of an organisation-wide install, which isn't supported.",
  ),
  [],
  "Dismiss",
);

function turnedDown(service: ChatService | null): SlackRowState {
  return row(
    failed("A Slack admin turned this down."),
    [...copyRequest(service), button("add", "Try again", "other")],
    "Dismiss",
  );
}

function refused(
  refusal: SlackAppRefusal,
  service: ChatService | null,
): SlackRowState {
  switch (refusal) {
    case "name_needs_latin":
      return row(
        failed("Slack needs a name in Latin letters."),
        [RENAME],
        "Dismiss",
      );
    case "name_reserved":
      return row(failed("Slack doesn't allow this name."), [RENAME], "Dismiss");
    case "admin_denied":
      return turnedDown(service);
    case "app_limit":
      return row(
        failed("This workspace has reached Slack's app limit."),
        [button("manage_apps", "Manage apps in Slack", "other_in_slack")],
        "Dismiss",
      );
    case "guest":
      return row(failed("A Slack guest can't do this."), [], "Dismiss");
  }
}

function everythingIn(names: readonly string[]): string {
  if (names.length === 0) return "";
  return ` · everything in ${names.length === 1 ? placeName(names[0], null) : `${names.length} channels`}`;
}

/** The bot has to be given permissions in Slack before all of it works there. */
export function needsPermissions(service: ChatService | null): boolean {
  const permissions = service?.permissions ?? null;
  return permissions === "refused" || permissions === "needs_request";
}

function inSlackStatus(
  name: string,
  permissions: ChatService["permissions"] | null,
  service: ChatService | null,
): ServiceRowStatus {
  if (service !== null && service.pausedSince !== null)
    return {
      text: `Slack is pausing messages to ${service.account === null ? "this workspace's" : `${service.account}'s`} bots.`,
      tone: "attention",
    };
  return {
    text: `@${name}`,
    detail:
      permissions === "requested"
        ? " · permissions waiting for approval"
        : everythingIn(service?.everything ?? []),
    tone: "plain",
  };
}

function inSlack(name: string, facts: SlackRowFacts): SlackRowState {
  const { failed: write, pressFailed, service } = facts;
  const canEdit = facts.canEdit && service?.canEdit !== false;
  const permissions = service?.permissions ?? null;
  const state = (
    status: ServiceRowStatus,
    buttons: readonly SlackRowButton[],
  ): SlackRowState => ({
    ...row(status, buttons, null),
    menu: canEdit ? "in_slack" : null,
  });
  const ask =
    permissions === "needs_request"
      ? "Request new permissions"
      : "Allow new permissions";
  const outdated = needsPermissions(service);
  const buttons =
    outdated && canEdit ? [button("permissions", ask, "next")] : [OPEN];
  if (write === "disconnect")
    return state(failed("Couldn't remove it. Try again."), buttons);
  if (pressFailed && outdated)
    return state(failed("Couldn't ask Slack. Try again."), buttons);
  if (service?.permissionsTurnedDown === true)
    return state(failed("A Slack admin turned down the new permissions."), [
      ...copyRequest(service),
      ...(canEdit ? [button("permissions", "Try again", "other")] : buttons),
    ]);
  if (outdated) return state(plain("Needs new permissions in Slack"), buttons);
  return state(inSlackStatus(name, permissions, service), buttons);
}

/**
 * The trip is open, and the person is back without an answer from it. Slack's
 * page never says that it sent the admins a request instead.
 */
function unanswered({ attempt, away, service }: SlackRowFacts): boolean {
  return (
    !away &&
    service?.waiting?.for === "workspace" &&
    attempt !== null &&
    attemptPhase(attempt) === "waiting"
  );
}

/** Slack's admins decide, about Traycer or about this bot's own app. */
function awaitingAdmins(facts: SlackRowFacts): SlackRowState {
  const { attempt, botName, service } = facts;
  const wait = service?.waiting ?? null;
  if (wait?.turnedDown === true) return turnedDown(service);
  const ownPage = wait?.for === "workspace";
  const trip = unanswered(facts) ? attempt : null;
  const copied = trip?.state.kind === "waiting" && trip.state.copied;
  const line =
    wait?.for === "first_bot"
      ? `Waiting for approval of @${botName}`
      : "Waiting for approval";
  return {
    ...row(
      {
        text: copied ? `${line} · ${CONNECTOR_LIST_COPY.linkCopied}` : line,
        tone: "asked",
      },
      [
        ...copyRequest(service),
        ...(ownPage
          ? [button("finish", "Finish in Slack", "other_in_slack")]
          : []),
      ],
      "Cancel",
    ),
    attempt: trip,
    menu: ownPage ? "turned_down" : null,
  };
}

/** Slack's request page never sends the person back, so their trip runs out. */
export function ranOut({ failure }: ReturnView): boolean {
  return failure?.code === "connector_state_expired";
}

/** Null once the attempt has nothing more to say than the server's own facts. */
function browserTrip(
  view: ReturnView,
  service: ChatService | null,
): SlackRowState | null {
  const phase = attemptPhase(view);
  if (phase !== "failed") {
    const { tone, line } = attemptStatus(
      view,
      phase,
      "Slack",
      "Waiting for Slack",
    );
    return {
      ...row({ tone: ATTEMPT_TONES[tone], text: line }, [], "Cancel"),
      attempt: view,
    };
  }
  if (ranOut(view) && (service?.waiting ?? null) !== null) return null;
  const code = view.failure?.code ?? "";
  if (code === "connector_organisation_install") return ORGANISATION_WIDE;
  const { retry, line } = connectorFailureLine(
    view.failure ?? { code, reason: null, approvalUrl: null },
    {
      catalogueId: "slack",
      name: "Slack",
      environment: null,
      connectorsUrl: null,
    },
  );
  return retry ? COULD_NOT_CONNECT : row(failed(line), [], "Dismiss");
}

/** What Slack still has to settle before the bot can be added. */
function stillOpen(
  app: Exclude<SlackAppState, { readonly state: "connected" }>,
  facts: SlackRowFacts,
): SlackRowState | null {
  const { service } = facts;
  if (service?.organisationWide === true) return ORGANISATION_WIDE;
  if (app.state === "waiting" || (service?.waiting ?? null) !== null)
    return awaitingAdmins(facts);
  if (app.state === "install")
    return row(
      plain("Not in Slack yet"),
      [button("install", "Install in Slack", "next_in_slack")],
      "Dismiss",
    );
  return null;
}

/** Whom to ask where this person can't connect the service or add the bot. */
export function whomToAsk(
  { account, canEdit, reconnect, whoCanConnect }: ChatService,
  serviceName: string,
): string | null {
  if (canEdit === false) {
    if (whoCanConnect === null)
      return `Ask a team admin to let you add it to ${serviceName}.`;
    if (account !== null && !reconnect)
      return `${whoCanConnect} can let you add it to ${serviceName}.`;
  }
  return whoCanConnect === null
    ? null
    : `${whoCanConnect} can connect ${serviceName}`;
}

/** What has to happen first, by somebody else or in Slack, to add this bot. */
export function needsConnection(
  service: ChatService | null,
): SlackRowState | null {
  if (service === null) return null;
  const line = whomToAsk(service, "Slack");
  if (line !== null) return row(plain(line), copyRequest(service), "Dismiss");
  return service.reconnect
    ? row(plain("Not in Slack yet"), [CONNECT_AGAIN], "Dismiss")
    : null;
}

/** Whether a press on Slack adds the bot, or tells whom to ask for that. */
export function slackPressLeadsOn(
  canEdit: boolean,
  service: ChatService | null,
): boolean {
  return (
    canEdit ||
    (service !== null &&
      (service.whoCanConnect !== null || service.canEdit === false))
  );
}

/**
 * For somebody who may not change the bot: the line, and whom to ask. What is
 * left to press writes nothing.
 */
function readOnly(
  state: SlackRowState,
  { asked, service }: SlackRowFacts,
): SlackRowState {
  const tellsWhom = slackPressLeadsOn(false, service);
  return row(
    state.status,
    state.buttons.filter(
      ({ press }) => press === "copy_request" || (press === "add" && tellsWhom),
    ),
    asked ? "Dismiss" : null,
  );
}

/** For a bot's owner whom the server refuses every change. */
function withoutRight(
  app: Exclude<SlackAppState, { readonly state: "connected" }>,
  facts: SlackRowFacts,
): SlackRowState | null {
  const state = stillOpen(app, facts) ?? underWay(app, facts);
  if (state === null)
    return facts.asked ? needsConnection(facts.service) : null;
  const buttons = state.buttons.filter(({ press }) => press === "copy_request");
  return row(state.status, buttons, null);
}

/**
 * How the bot stands with Slack. Null while it is out of Slack with nothing to
 * say, so that Slack is offered among the services to add.
 */
export function slackRowState(facts: SlackRowFacts): SlackRowState | null {
  const { app } = facts;
  if (app === undefined)
    return facts.readFailed
      ? row(
          failed("Couldn't load Slack."),
          [button("read_again", "Retry", "other")],
          null,
        )
      : row(waiting("Loading"), [], null);
  if (app.state === "connected") return inSlack(app.name, facts);
  if (facts.service?.canEdit === false) return withoutRight(app, facts);
  const state = outsideSlack(app, facts);
  return state === null || facts.canEdit ? state : readOnly(state, facts);
}

/** A press or an add under way, and a Cancel of it that did not go through. */
function underWay(
  app: SlackAppState,
  { attempt, botName, holder, failed: write }: SlackRowFacts,
): SlackRowState | null {
  const adding = row(waiting(`Adding @${botName}`), [], "Cancel");
  if (holder === "connect") return adding;
  if (holder === "sign_in" && attempt === null)
    return row(waiting("Waiting for Slack"), [], "Cancel");
  if (write === "disconnect")
    return row(failed("Couldn't cancel. Try again."), [], "Cancel");
  return app.state === "creating" ? adding : null;
}

function settledOutsideSlack(
  app: Exclude<SlackAppState, { readonly state: "connected" }>,
  facts: SlackRowFacts,
): SlackRowState | null {
  const { refusal, service } = facts;
  return (
    // The last press outranks what the server knew before it.
    (facts.asked ? needsConnection(service) : null) ??
    stillOpen(app, facts) ??
    (facts.failed === "connect" ? COULD_NOT_CONNECT : null) ??
    (refusal === null ? null : refused(refusal, service)) ??
    (service?.removed === true ? REMOVED_IN_SLACK : null)
  );
}

function outsideSlack(
  app: Exclude<SlackAppState, { readonly state: "connected" }>,
  facts: SlackRowFacts,
): SlackRowState | null {
  const { attempt, service } = facts;
  const busy =
    (attempt === null || unanswered(facts)
      ? null
      : browserTrip(attempt, service)) ?? underWay(app, facts);
  if (busy !== null) return busy;
  const settled = settledOutsideSlack(app, facts);
  const noPage = attempt === null ? facts.noPage : null;
  if (settled === null) return noPage === null ? null : COULD_NOT_CONNECT;
  if (facts.pressFailed)
    return { ...settled, status: failed("Couldn't update Slack. Try again.") };
  if (noPage === null) return settled;
  return {
    ...settled,
    status: failed("Couldn't connect. Try again."),
    leave: noPage === "finish" ? "Dismiss" : settled.leave,
  };
}

/** What "Remove from Slack" costs, before it is done. */
export function slackRemovalLine(service: ChatService | null): string {
  const again = "Added again, it starts with no channels.";
  if (service === null || service.channels === 0) return again;
  const { channels, everything } = service;
  const leaves = `It leaves ${channels} ${channels === 1 ? "channel" : "channels"}`;
  if (everything.length === 0) return `${leaves}. ${again}`;
  const watched =
    everything.length === 1
      ? placeName(everything[0], null)
      : `${everything.length} of them`;
  return `${leaves} and stops watching ${watched}. ${again}`;
}

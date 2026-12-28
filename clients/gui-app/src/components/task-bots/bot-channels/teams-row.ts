import type {
  TeamsAppState,
  TeamsRequest,
} from "@traycer/protocol/environment/connector-teams-app";
import type { TeamsApproval } from "@traycer/protocol/environment/connector-returns";
import type { ServiceRowStatus } from "./service-row";
import { CONNECT_FAILED_LINE, TEAMS_ROW_COPY as COPY } from "./teams-row-copy";
import {
  teamsConnectRequestText,
  teamsRequestText,
  type TeamsRequestSubject,
} from "@/components/settings/environment/teams-request";
import type { TeamsAppWrite } from "@/hooks/bot-connectors/use-bot-teams-app";

/** The longest name Teams gives an app. */
const TEAMS_NAME_LIMIT = 30;

export function fitsTeams(name: string): boolean {
  return name.length <= TEAMS_NAME_LIMIT;
}

/** What a press on the row does. */
export type TeamsRowStep =
  | { readonly kind: "trip"; readonly approval: TeamsApproval }
  | { readonly kind: "pick" }
  | { readonly kind: "rename" }
  | { readonly kind: "open"; readonly url: string }
  | { readonly kind: "write"; readonly write: TeamsAppWrite }
  /** Ends the environment's request, and the connection that waits for it. */
  | { readonly kind: "cancel-connection" }
  /** The bot isn't being added any more. Nothing outside the app changes. */
  | { readonly kind: "leave" };

export interface TeamsRow {
  readonly tone: ServiceRowStatus["tone"];
  readonly line: string;
  /** Said after the bot's name in `line`, and cut where there is no room. */
  readonly detail: string | null;
  /** Shown in full under the status where there is room for more than a line. */
  readonly note: string | null;
  /** What Copy request copies. */
  readonly request: string | null;
  readonly action: {
    readonly label: string;
    /** The one thing to do next, where the row has another way on too. */
    readonly primary: boolean;
    readonly step: TeamsRowStep;
  } | null;
  readonly end: {
    readonly label: "Cancel" | "Dismiss";
    readonly step: TeamsRowStep;
  } | null;
  /** The bot is in Teams, so it has "Open in Teams" and a "⋯". */
  readonly inTeams: ConnectedTeamsApp | null;
}

export type OwnTeamsAppState = Exclude<
  TeamsAppState,
  { readonly state: "unavailable" }
>;
export type ConnectedTeamsApp = Extract<
  TeamsAppState,
  { readonly state: "connected" }
>;

export interface TeamsRowInput {
  readonly app: OwnTeamsAppState;
  /** The saved Teams choice. Older servers only expose the bot's title. */
  readonly wantedName?: string | null;
  readonly bot: NonNullable<TeamsRequestSubject["bot"]>;
  /** The environment by name. Null where it isn't known. */
  readonly environment: string | null;
  readonly canEdit: boolean;
  /** The bot's computer is gone, so its app can only be taken away. */
  readonly removalsOnly: boolean;
  /** Somebody pressed Teams for this bot and hasn't left it since. */
  readonly adding: boolean;
  /** An administrator has answered for the bot, whoever asked and wherever. */
  readonly answered: boolean;
  readonly pending: readonly TeamsAppWrite[];
  readonly failed: TeamsAppWrite | null;
  /** The refusal is from before the last press. */
  readonly refusalSeen: boolean;
  /** Whose account is in no team, once the list of teams came back empty. */
  readonly noTeams: { readonly ofName: string | null } | null;
  /** Channels where the bot hears everything, for the connected status line. */
  readonly everythingIn: readonly string[];
}

/** Every part of a row that says nothing and offers nothing. */
const BARE: Omit<TeamsRow, "tone" | "line"> = {
  detail: null,
  note: null,
  request: null,
  action: null,
  end: null,
  inTeams: null,
};
const LEAVE: TeamsRow["end"] = { label: "Cancel", step: { kind: "leave" } };
const PUT_AWAY: TeamsRow["end"] = { label: "Dismiss", step: { kind: "leave" } };

function primary(label: string, step: TeamsRowStep): TeamsRow["action"] {
  return { label, primary: true, step };
}

function disconnect(installKey: string | null): TeamsRowStep {
  return { kind: "write", write: { op: "disconnect", installKey } };
}

/** "Engineering", "Engineering and Marketing", "Engineering, Sales and Support". */
export function teamNames(names: readonly string[]): string {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Whether the bot is in Teams (so its Listening panel can open). Null while
 * the app state is still loading.
 */
export function teamsAppInTeams(
  app: TeamsAppState | undefined,
  pending: readonly TeamsAppWrite[],
): boolean | null {
  if (app === undefined) return null;
  if (app.state !== "connected") return false;
  if (app.teams.length === 0) {
    if (pending.some((write) => write.op === "teams" && write.add.length > 0))
      return false;
    return !app.removedInTeams && app.access === "each";
  }
  return !allTeamsAdding(app);
}

export function allTeamsAdding(app: ConnectedTeamsApp): boolean {
  return (
    app.teams.length > 0 && app.teams.every((team) => team.state === "adding")
  );
}

/**
 * A bot's Teams row. Null while it isn't in Teams and nobody is adding it: then
 * Teams is one of the services the bot can still be added to.
 */
export function teamsRow(input: TeamsRowInput): TeamsRow | null {
  const row = currentRow(input);
  const end = row?.end;
  if (
    end?.label === "Cancel" &&
    end.step.kind === "write" &&
    end.step.write.op === "disconnect"
  ) {
    const { installKey } = end.step.write;
    if (
      input.pending.some(
        (write) =>
          write.op === "disconnect" &&
          (write.installKey === null || write.installKey === installKey),
      )
    )
      return { ...BARE, tone: "waiting", line: COPY.cancelling };
  }
  return row;
}

function currentRow(input: TeamsRowInput): TeamsRow | null {
  const { app, canEdit, removalsOnly } = input;
  let row: TeamsRow;
  switch (app.state) {
    case "creating":
      row = addingRow(input.bot.name, app.installKey);
      break;
    case "submitted":
      row = submittedRow(input, app);
      break;
    case "connected":
      row = connectedRow(input, app);
      break;
    case "not_connected":
    case "asked":
    case "sign_in":
    case "none":
      if (removalsOnly) return null;
      return canEdit ? addableRow(input, app) : askingRow(input, app);
  }
  if (removalsOnly)
    return {
      ...row,
      request: null,
      action: null,
      end: canEdit ? row.end : null,
    };
  return canEdit ? row : { ...row, action: null, end: null };
}

function addingRow(name: string, installKey: string | null): TeamsRow {
  return {
    ...BARE,
    tone: "waiting",
    line: COPY.adding(name),
    end: { label: "Cancel", step: disconnect(installKey) },
  };
}

function submittedRow(
  { bot }: TeamsRowInput,
  app: Extract<TeamsAppState, { readonly state: "submitted" }>,
): TeamsRow {
  const step = disconnect(app.installKey);
  // A null request is a reader who can't write: the state, and nothing to press.
  if (app.request === null)
    return app.answer === "refused"
      ? { ...BARE, tone: "failed", line: COPY.turnedDown }
      : { ...BARE, tone: "asked", line: COPY.waitingForTeamsAdmin };
  if (app.answer === "refused")
    return {
      ...BARE,
      tone: "failed",
      line: COPY.turnedDown,
      action: primary(COPY.sendAgain, {
        kind: "write",
        write: { op: "submit" },
      }),
      end: { label: "Dismiss", step },
    };
  return {
    ...BARE,
    tone: "asked",
    line: COPY.waitingForTeamsAdmin,
    request: requestText(app.request, bot),
    end: { label: "Cancel", step },
  };
}

function connectedRow(input: TeamsRowInput, app: ConnectedTeamsApp): TeamsRow {
  const { bot, pending } = input;
  const { installKey, teams } = app;
  if (allTeamsAdding(app))
    return {
      ...addingRow(app.name, installKey),
      note: COPY.setupWait,
    };
  const adding = teams.filter((team) => team.state === "adding");
  const failed = teams.filter((team) => team.state === "failed");
  const inTeams: TeamsRow = {
    ...BARE,
    tone: "plain",
    line: `@${app.name}`,
    note:
      adding.length === 0
        ? null
        : COPY.stillAdding(
            app.name,
            adding.map(({ name }) => name),
          ),
    inTeams: app,
  };
  if (failed.length > 0)
    return {
      ...inTeams,
      tone: "attention",
      line: COPY.notIn(app.name, teamNames(failed.map(({ name }) => name))),
      action: primary(COPY.tryAgain, {
        kind: "write",
        write: {
          op: "teams",
          installKey,
          add: failed.map(({ teamId }) => teamId),
          remove: [],
        },
      }),
    };
  if (teams.length === 0) {
    if (pending.some((write) => write.op === "teams" && write.add.length > 0))
      return addingRow(app.name, installKey);
    return noTeamRow(app, bot, inTeams);
  }
  if (app.change === "asked")
    return {
      ...inTeams,
      line: COPY.changeAsked(app.name),
      request: app.request === null ? null : requestText(app.request, bot),
    };
  if (app.change === "sent" || !app.reached)
    return { ...inTeams, detail: ` · ${COPY.canTakeHours}` };
  if (input.wantedName !== null && app.name !== (input.wantedName ?? bot.name))
    return { ...inTeams, line: COPY.stillShows(app.name) };
  return { ...inTeams, detail: connectedDetail(app, input.everythingIn) };
}

/** The teams the bot is in, without those that are still adding it. */
export function addedTeams(app: ConnectedTeamsApp): ConnectedTeamsApp["teams"] {
  return app.teams.filter((team) => team.state === "added");
}

function connectedDetail(
  app: ConnectedTeamsApp,
  everythingIn: readonly string[],
): string | null {
  const added = addedTeams(app);
  const limited = added.filter((team) => !team.hearsAll);
  // Such a team hears no whole channel, whatever is set for the channel.
  if (limited.length > 0 && limited.length === added.length)
    return ` · ${COPY.mentionsOnly}`;
  const parts: string[] = [];
  if (everythingIn.length === 1)
    parts.push(COPY.everythingInOne(everythingIn[0]));
  else if (everythingIn.length > 1)
    parts.push(COPY.everythingInMany(everythingIn.length));
  if (limited.length === 1) parts.push(COPY.mentionsOnlyInOne(limited[0].name));
  else if (limited.length > 1)
    parts.push(COPY.mentionsOnlyInMany(limited.length));
  return parts.length === 0 ? null : ` · ${parts.join(" · ")}`;
}

/** The app is in the organization, and in none of its teams. */
function noTeamRow(
  app: ConnectedTeamsApp,
  bot: TeamsRowInput["bot"],
  inTeams: TeamsRow,
): TeamsRow {
  const { access, installKey, addUrl } = app;
  // With less access people add it in Teams, so Traycer only opens its page.
  const opens: TeamsRowStep | null =
    addUrl === null ? null : { kind: "open", url: addUrl };
  const add: TeamsRowStep | null = access === "full" ? { kind: "pick" } : opens;
  if (app.removedInTeams)
    return {
      ...BARE,
      tone: "plain",
      line: COPY.removedInTeams,
      action: add && primary(COPY.addAgain, add),
      end: { label: "Dismiss", step: disconnect(installKey) },
    };
  if (access === "full")
    return {
      ...BARE,
      tone: "asked",
      line: COPY.noTeamYet,
      action: {
        label: COPY.chooseTeams,
        primary: false,
        step: { kind: "pick" },
      },
      end: { label: "Cancel", step: disconnect(installKey) },
    };
  return {
    ...inTeams,
    tone: "asked",
    line: COPY.approvedSoon,
    request: app.request === null ? null : requestText(app.request, bot),
    action: add && { label: COPY.addToTeam, primary: false, step: add },
  };
}

type UnaddedTeamsApp = Extract<
  TeamsAppState,
  { readonly state: "not_connected" | "asked" | "sign_in" | "none" }
>;

/**
 * Whom to ask, for somebody who may not add the bot. Null where they have
 * nothing to ask for. ✕ writes nothing.
 */
function askingRow(
  input: TeamsRowInput,
  app: UnaddedTeamsApp,
): TeamsRow | null {
  if (!input.adding && !input.answered) return null;
  const row = standingRow({ ...input, refusalSeen: false }, app);
  return row === null || row.request === null
    ? null
    : { ...row, action: null, end: input.adding ? PUT_AWAY : null };
}

/** ✕ that stops adding the bot, where nobody is adding it, would do nothing. */
function withoutIdleLeave(row: TeamsRow, adding: boolean): TeamsRow {
  return adding || row.end?.step.kind !== "leave" ? row : { ...row, end: null };
}

function addableRow(
  input: TeamsRowInput,
  app: UnaddedTeamsApp,
): TeamsRow | null {
  const row = unaddedRow(input, app);
  return row === null ? null : withoutIdleLeave(row, input.adding);
}

function unaddedRow(
  input: TeamsRowInput,
  app: UnaddedTeamsApp,
): TeamsRow | null {
  const { bot, failed } = input;
  if (input.pending.some((write) => write.op !== "disconnect"))
    return addingRow(bot.name, null);
  if (!input.adding && !input.answered) return null;
  if (!fitsTeams(bot.name))
    return {
      ...BARE,
      tone: "failed",
      line: COPY.nameTooLong(TEAMS_NAME_LIMIT),
      action: primary(COPY.rename, { kind: "rename" }),
      end: PUT_AWAY,
    };
  if (failed !== null)
    return {
      ...BARE,
      tone: "failed",
      line: CONNECT_FAILED_LINE,
      action: primary(COPY.tryAgain, { kind: "write", write: failed }),
      end: PUT_AWAY,
    };
  return standingRow(input, app);
}

/** How a bot that isn't in Teams stands there, by what the server says. */
function standingRow(
  input: TeamsRowInput,
  app: UnaddedTeamsApp,
): TeamsRow | null {
  const { bot } = input;
  switch (app.state) {
    case "not_connected":
      return app.askName === null
        ? null
        : {
            ...BARE,
            tone: "plain",
            line: COPY.canConnect(app.askName),
            request: teamsConnectRequestText(
              input.environment ?? "our environment",
              bot.name,
              input.canEdit,
            ),
            end: PUT_AWAY,
          };
    case "asked":
      return askedRow(bot, app);
    case "sign_in":
      return signInRow(bot, app);
    case "none":
      return noAppRow(input, app);
  }
}

function askedRow(
  bot: TeamsRowInput["bot"],
  app: Extract<TeamsAppState, { readonly state: "asked" }>,
): TeamsRow {
  const refused = app.answer === "refused";
  if (app.request === null)
    return {
      ...BARE,
      tone: refused ? "failed" : "asked",
      line: refused ? COPY.requestTurnedDown : COPY.waitingForApproval,
    };
  const full = app.request.ask === "full";
  const waiting = full ? COPY.waitingForGlobalAdmin : COPY.waitingForApproval;
  return {
    ...BARE,
    tone: refused ? "failed" : "asked",
    line: refused ? COPY.requestTurnedDown : waiting,
    request: requestText(app.request, bot),
    // A smaller approval is the way on where the wide one isn't given.
    action: full
      ? {
          label: COPY.lessAccess,
          primary: refused,
          step: { kind: "trip", approval: "submit" },
        }
      : null,
    end: {
      label: refused ? "Dismiss" : "Cancel",
      step: { kind: "cancel-connection" },
    },
  };
}

function signInRow(
  bot: TeamsRowInput["bot"],
  app: Extract<TeamsAppState, { readonly state: "sign_in" }>,
): TeamsRow {
  const { name, request } = app;
  const approved = app.reason === "approved";
  const signIn: TeamsRowStep = { kind: "trip", approval: "sign_in" };
  const copied =
    request === null
      ? null
      : teamsRequestText(request, { bot, approved, cannotAdd: null });
  if (approved)
    return {
      ...BARE,
      tone: request === null ? "done" : "asked",
      line: request === null ? COPY.approved : COPY.stillHasToSignIn(name),
      request: copied,
      // With less access signing in only lets this person add the bot itself.
      action:
        request === null
          ? primary(
              app.access === "full"
                ? COPY.signInToChooseTeams
                : COPY.signInToAdd(bot.name),
              signIn,
            )
          : null,
      end: { label: "Cancel", step: { kind: "cancel-connection" } },
    };
  return {
    ...BARE,
    tone: "failed",
    line: COPY.signInEnded(name),
    request: copied,
    action: request === null ? primary(COPY.signInAgain, signIn) : null,
    end: PUT_AWAY,
  };
}

function noAppRow(
  { bot, adding, refusalSeen, noTeams }: TeamsRowInput,
  app: Extract<TeamsAppState, { readonly state: "none" }>,
): TeamsRow {
  const { refusal, refusalName, request } = app;
  if (refusal !== null && !refusalSeen) {
    const cannotAdd = refusal === "account_cannot_add" ? refusalName : null;
    return {
      ...BARE,
      tone: "failed",
      line:
        refusal === "custom_apps_off"
          ? COPY.customAppsOff(refusalName)
          : COPY.accountCannotAdd(refusalName),
      request:
        request === null
          ? null
          : teamsRequestText(request, { bot, approved: false, cannotAdd }),
      end: PUT_AWAY,
    };
  }
  if (app.access === "each")
    // Only a bot that somebody is adding here goes in without another press.
    return adding
      ? addingRow(bot.name, null)
      : {
          ...BARE,
          tone: "done",
          line: COPY.approved,
          action: primary(COPY.addToTeams, {
            kind: "write",
            write: { op: "submit" },
          }),
          end: LEAVE,
        };
  if (noTeams !== null)
    return {
      ...BARE,
      tone: "failed",
      line: COPY.inNoTeam(noTeams.ofName),
      action: primary(COPY.useAnotherAccount, {
        kind: "trip",
        approval: "sign_in",
      }),
      end: PUT_AWAY,
    };
  return {
    ...BARE,
    tone: "asked",
    line: COPY.noTeamYet,
    action: { label: COPY.chooseTeams, primary: false, step: { kind: "pick" } },
    end: LEAVE,
  };
}

function requestText(request: TeamsRequest, bot: TeamsRowInput["bot"]): string {
  return teamsRequestText(request, { bot, approved: false, cannotAdd: null });
}

import { ATTEMPT_TONES } from "../attempt-tones";
import {
  discordRefusedSenderWord,
  type DiscordBot,
  type DiscordBotRefusal,
  type DiscordServer,
  type DiscordWaitingBot,
} from "@traycer/protocol/environment/connector-discord-bots";
import { connectorFailureLine } from "@traycer/protocol/environment/connector-list";
import {
  attemptPhase,
  attemptStatus,
} from "@/components/settings/environment/connector-attempt-status";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import { formatClockTime } from "@/lib/relative-time";
import type { ServiceRowStatus } from "../service-row";

type DiscordNameTaken = Extract<
  DiscordBotRefusal,
  { readonly kind: "name_taken" }
>;

/** One bot in one server, or on its way there. */
export interface BotInDiscord {
  readonly id: string;
  /** Null until somebody has picked the server on Discord's page. */
  readonly server: Pick<DiscordServer, "serverId" | "name"> | null;
  /** The bot's name in that server. */
  readonly name: string;
  readonly state:
    | {
        readonly kind: "waiting";
        /** Whom it waits for: the person on Discord's page, or a server's admin. */
        readonly for: DiscordWaitingBot["for"];
      }
    | { readonly kind: "adding" }
    | { readonly kind: "refused"; readonly refusal: DiscordBotRefusal }
    | {
        readonly kind: "live";
        readonly installKey: string;
        readonly openUrl: string;
        /** When Discord stopped answering, or null while it does. */
        readonly reconnectingSince: number | null;
        /** Its new name is one the server already has, so it kept the old one. */
        readonly nameTaken: DiscordNameTaken | null;
      }
    | { readonly kind: "lost" }
    | { readonly kind: "removing" };
}

function stateIn(
  server: DiscordServer,
  bot: DiscordBot,
): BotInDiscord["state"] {
  switch (bot.state) {
    case "adding":
      return bot.refusal === null
        ? { kind: "adding" }
        : { kind: "refused", refusal: bot.refusal };
    case "live":
      return {
        kind: "live",
        installKey: server.install.installKey,
        openUrl: server.openUrl,
        reconnectingSince:
          server.reconnectingSince === null
            ? null
            : Date.parse(server.reconnectingSince),
        nameTaken: bot.refusal?.kind === "name_taken" ? bot.refusal : null,
      };
    case "lost":
    case "removing":
      return { kind: bot.state };
  }
}

export function botInServer(
  server: DiscordServer,
  bot: DiscordBot,
): BotInDiscord {
  return {
    id: bot.id,
    server,
    name: bot.name,
    state: stateIn(server, bot),
  };
}

export function waitingBot(wait: DiscordWaitingBot): BotInDiscord {
  return {
    id: wait.id,
    server: null,
    name: wait.title,
    state: { kind: "waiting", for: wait.for },
  };
}

/** Discord allows a role 100 letters, and the name above a post 80. */
export const DISCORD_NAME_LIMIT = 80;

export type DiscordPress = "add" | "allow" | "open";

interface DiscordButton {
  readonly press: DiscordPress;
  readonly label: string;
  /** The step that brings the bot into the server. */
  readonly next: boolean;
  /** Has the line under the status to itself. */
  readonly below: boolean;
  /** Opens Discord. */
  readonly external: boolean;
}

/** How a bot stands with a server in one line, and what can be done about it. */
export interface DiscordRowState {
  readonly status: ServiceRowStatus;
  /** Why its answers don't come under its own name. */
  readonly note: string | null;
  readonly button: DiscordButton | null;
  /** The browser trip that is under way, with its own ways back. */
  readonly attempt: ReturnView | null;
  /** The server's admin has to approve, so there is a message to send them. */
  readonly asksAdmin: boolean;
  /** The name to offer where the bot's own is taken. */
  readonly suggestedName: string | null;
  /** That name is for a bot that is in the server already. */
  readonly renames: boolean;
  /** "⋯": another server, and out of this one. */
  readonly menu: boolean;
  /** ✕ ends a wait, or clears a refusal. */
  readonly leaves: boolean;
}

export interface DiscordRowFacts {
  readonly entry: BotInDiscord;
  readonly canEdit: boolean;
  /** What a press on this row waits for. `page`: Discord's page is to open. */
  readonly pending: "add" | "page" | "remove" | null;
  /** The last press on this row that did not go through. */
  readonly failed: "add" | "remove" | null;
  /** The name that press gives the bot in the server. Null: its own. */
  readonly askedName: string | null;
  /**
   * The name of a rename that Discord may still be behind on. Null once the
   * person has chosen another name for this server since.
   */
  readonly newName: string | null;
  /** The trip to Discord's page that was started for this row. */
  readonly attempt: ReturnView | null;
}

const ADD_AGAIN: DiscordButton = {
  press: "add",
  label: "Add again",
  next: true,
  below: false,
  external: false,
};
const TRY_AGAIN: DiscordButton = {
  press: "add",
  label: "Try again",
  next: false,
  below: false,
  external: false,
};
const ALLOW: DiscordButton = {
  press: "allow",
  label: "Allow in Discord",
  next: true,
  below: true,
  external: false,
};
const OPEN: DiscordButton = {
  press: "open",
  label: "Open in Discord",
  next: false,
  below: false,
  external: true,
};

const NOTHING: Omit<DiscordRowState, "status"> = {
  note: null,
  button: null,
  attempt: null,
  asksAdmin: false,
  suggestedName: null,
  renames: false,
  menu: false,
  leaves: false,
};

const plain = (text: string): ServiceRowStatus => ({ text, tone: "plain" });
const waiting = (text: string): ServiceRowStatus => ({ text, tone: "waiting" });
const blocked = (text: string): ServiceRowStatus => ({ text, tone: "blocked" });
const failed = (text: string): ServiceRowStatus => ({ text, tone: "failed" });

const nameTaken = (
  refusal: DiscordNameTaken,
): Pick<DiscordRowState, "status" | "suggestedName"> => ({
  status: blocked(`${refusal.serverName} already has @${refusal.name}`),
  suggestedName: refusal.suggestion ?? refusal.name,
});

/** A live bot whose next name Discord has not answered yet. */
const RENAMING: DiscordRowState = {
  ...NOTHING,
  status: waiting("Renaming in Discord…"),
  button: OPEN,
  menu: true,
};

function refused(refusal: DiscordBotRefusal): DiscordRowState {
  const server = refusal.serverName;
  switch (refusal.kind) {
    case "name_taken":
      return {
        ...NOTHING,
        ...nameTaken(refusal),
        leaves: true,
      };
    case "no_room":
      return {
        ...NOTHING,
        status: blocked(`${server} has 250 roles, Discord’s limit`),
        button: TRY_AGAIN,
        leaves: true,
      };
    case "needs_permission":
      return {
        ...NOTHING,
        status: blocked(`${server} doesn’t let Traycer add bots`),
        button: ALLOW,
        leaves: true,
      };
  }
}

function browserTrip(view: ReturnView): DiscordRowState {
  const phase = attemptPhase(view);
  if (phase !== "failed") {
    const { tone, line } = attemptStatus(
      view,
      phase,
      "Discord",
      "Waiting for Discord",
    );
    return {
      ...NOTHING,
      status: { tone: ATTEMPT_TONES[tone], text: line },
      attempt: view,
      leaves: true,
    };
  }
  const { retry, line } = connectorFailureLine(
    view.failure ?? { code: "", reason: null, approvalUrl: null },
    {
      catalogueId: "discord",
      name: "Discord",
      environment: null,
      connectorsUrl: null,
    },
  );
  return {
    ...NOTHING,
    status: failed(retry ? "Couldn't connect." : line),
    button: retry ? TRY_AGAIN : null,
    leaves: true,
  };
}

function showFailedPress(
  state: DiscordRowState,
  facts: DiscordRowFacts,
): DiscordRowState {
  if (facts.failed === "remove")
    return {
      ...state,
      status: failed(
        state.leaves
          ? "Couldn't cancel. Try again."
          : "Couldn't remove it. Try again.",
      ),
    };
  // The list knows better what came of a name whose answer was lost.
  if (
    facts.failed === "add" &&
    facts.entry.state.kind === "live" &&
    (state.suggestedName === null ||
      facts.entry.state.nameTaken?.name === facts.askedName)
  )
    return state;
  // The field is the way to ask again, and keeps what was typed.
  if (facts.failed === "add" && state.suggestedName !== null)
    return {
      ...state,
      status: failed(
        state.renames
          ? "Couldn't rename it. Try again."
          : "Couldn't add it. Try again.",
      ),
      suggestedName: facts.askedName ?? state.suggestedName,
    };
  if (facts.failed === "add")
    return {
      ...state,
      status: failed("Couldn't add it. Try again."),
      button: state.button ?? TRY_AGAIN,
      leaves: !state.menu,
    };
  return state;
}

function senderNote(name: string): string | null {
  const word = discordRefusedSenderWord(name);
  return word === null
    ? null
    : `Discord doesn’t allow “${word}” in a sender name. Answers come from Traycer.`;
}

function live(
  entry: BotInDiscord,
  state: Extract<BotInDiscord["state"], { readonly kind: "live" }>,
  newName: string | null,
): DiscordRowState {
  if (state.reconnectingSince !== null)
    return {
      ...NOTHING,
      status: waiting(
        `Reconnecting since ${formatClockTime(state.reconnectingSince)}`,
      ),
      menu: true,
    };
  // A refusal of an earlier name says nothing about the newest one.
  const taken =
    newName === null || newName === state.nameTaken?.name
      ? state.nameTaken
      : null;
  if (taken === null && newName !== null && newName !== entry.name)
    return RENAMING;
  if (taken !== null)
    return {
      ...NOTHING,
      ...nameTaken(taken),
      renames: true,
      button: OPEN,
      menu: true,
    };
  const server = entry.server === null ? "" : ` · ${entry.server.name}`;
  return {
    ...NOTHING,
    status: plain(`@${entry.name}${server}`),
    note: senderNote(entry.name),
    button: OPEN,
    menu: true,
  };
}

function settled(entry: BotInDiscord, newName: string | null): DiscordRowState {
  const { state } = entry;
  switch (state.kind) {
    case "waiting":
      return {
        ...NOTHING,
        status: waiting(
          state.for === "admin"
            ? "Waiting for a server admin"
            : "Waiting for Discord",
        ),
        asksAdmin: state.for === "admin",
        leaves: true,
      };
    case "adding":
      return { ...NOTHING, status: waiting(`Adding @${entry.name}`) };
    case "refused":
      return refused(state.refusal);
    case "live":
      return live(entry, state, newName);
    case "lost":
      return {
        ...NOTHING,
        status: blocked(`Removed from ${entry.server?.name ?? "Discord"}`),
        button: ADD_AGAIN,
        menu: true,
      };
    case "removing":
      return { ...NOTHING, status: waiting(`Removing @${entry.name}`) };
  }
}

function pendingAdd(
  entry: BotInDiscord,
  askedName: string | null,
): DiscordRowState {
  if (entry.state.kind === "live") return RENAMING;
  return settled(
    {
      ...entry,
      name: askedName ?? entry.name,
      state: { kind: "adding" },
    },
    null,
  );
}

/** For somebody who only looks: the line, and the way to Discord. */
function readOnly(state: DiscordRowState): DiscordRowState {
  return {
    ...NOTHING,
    status: state.status,
    note: state.note,
    renames: state.renames,
    button: state.button?.press === "open" ? state.button : null,
  };
}

/** The trip to the browser that the row's line is about. */
function tripShown(
  entry: BotInDiscord,
  attempt: ReturnView | null,
): ReturnView | null {
  if (attempt === null) return null;
  const { state } = entry;
  // An admin's own page settles the wait, whatever this app's trip came to.
  if (state.kind === "waiting" && state.for === "admin") return null;
  // So does a bot that is in the server, over a trip that failed before.
  if (state.kind === "live" && attemptPhase(attempt) === "failed") return null;
  return attempt;
}

/** How the bot stands with one server. */
export function discordRowState(facts: DiscordRowFacts): DiscordRowState {
  const { entry, attempt, newName } = facts;
  if (!facts.canEdit) return readOnly(settled(entry, newName));
  if (facts.pending === "add") return pendingAdd(entry, facts.askedName);
  if (facts.pending === "page")
    return {
      ...settled({ ...entry, state: { kind: "waiting", for: "person" } }, null),
      leaves: false,
    };
  if (facts.pending === "remove")
    return settled({ ...entry, state: { kind: "removing" } }, null);
  const trip = tripShown(entry, attempt);
  if (trip !== null) return browserTrip(trip);
  return showFailedPress(settled(entry, newName), facts);
}

export function discordRemovalLine(server: string | null): string {
  return `It stops answering in ${server ?? "Discord"}. Its messages there stay. Where people wrote its name, Discord shows @unknown-role.`;
}

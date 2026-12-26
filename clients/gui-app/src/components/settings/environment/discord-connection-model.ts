import type {
  ConnectorBotKey,
  ConnectorEditableBot,
} from "@traycer/protocol/environment/connector-bot-settings";
import type {
  DiscordBot,
  DiscordServer,
  DiscordWaitingBot,
} from "@traycer/protocol/environment/connector-discord-bots";
import { formatClockTime } from "@/lib/relative-time";
import type { ConnectorTone } from "./connector-list-row";
import type { ReturnView } from "./connector-return-broker";

export const DISCORD = "discord";

/** Discord in the Connectors list, with a row for each server. */
export interface DiscordListing {
  /** Empty until they are read. */
  readonly servers: readonly DiscordServer[];
  /** False until the first answer about the servers. */
  readonly answered: boolean;
  /** The bots that wait for a server's admin to let Traycer in. */
  readonly waits: readonly DiscordWaitingBot[];
  /** The open trip to Discord's page. Its server is null while it is a new one. */
  readonly trip: {
    readonly view: ReturnView;
    readonly serverId: string | null;
    readonly tryAgain: () => void;
    /** Ends it, or drops its line once it has failed. */
    readonly leave: () => void;
  } | null;
  /** The add that Discord hasn't answered yet. Its server is null for a new one. */
  readonly adding: { readonly serverId: string | null } | null;
  /** The add that did not go through. */
  readonly failed: {
    readonly serverId: string | null;
    readonly line: string;
    readonly tryAgain: () => void;
    readonly dismiss: () => void;
  } | null;
  /** The wait whose last ✕ did not go through. */
  readonly cancelFailed: string | null;
  /** The bot that this visit put into a server last. */
  readonly joined: {
    readonly serverId: string;
    readonly bot: DiscordPickedBot;
    /** Discord's reason, where it did not take the bot. */
    readonly refused: string | null;
  } | null;
  /** The server that the new one's row goes on as. */
  readonly arrived: string | null;
  /** A write is on its way, so no other may start. */
  readonly busy: boolean;
  /**
   * Asks which bot to add, to a new server where `serverId` is null. `opener`
   * gets focus back.
   */
  readonly addBot: (serverId: string | null, opener: HTMLElement) => void;
  /** Goes to Discord's page for a server that has to let Traycer in again. */
  readonly allowAgain: (server: DiscordServer) => void;
  readonly cancelWait: (wait: DiscordWaitingBot) => void;
  /** The installs of the servers that Discord has not let go of yet. */
  readonly leaving: ReadonlySet<string>;
  /** Resolves once the write has settled, whatever came of it. */
  readonly disconnect: (server: DiscordServer) => Promise<void>;
  /** What to call the person's own Discord account. Null: none is linked. */
  readonly account: string | null;
  /** Unlinks it. Resolves once the write has settled, whatever came of it. */
  readonly unlink: () => Promise<void>;
  /** "Add a bot to Discord". */
  readonly picker: {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly opener: HTMLElement | null;
    /** Null until they are read. */
    readonly bots: readonly ConnectorEditableBot[] | null;
    /** Reads them again. Null unless that failed. */
    readonly retry: (() => void) | null;
    readonly onPick: (bot: ConnectorEditableBot) => void;
    readonly onNewBot: () => void;
  };
}

/** How the list draws Discord. */
export type DiscordShown =
  /** In one ordinary row: this server puts no bots into Discord servers. */
  | { readonly kind: "ordinary" }
  /** Nobody knows which servers there are. */
  | {
      readonly kind: "unread";
      readonly fetching: boolean;
      readonly retry: () => void;
    }
  | { readonly kind: "servers"; readonly listing: DiscordListing };

export type DiscordPickedBot = ConnectorBotKey & { readonly title: string };

interface DiscordStanding {
  readonly tone: ConnectorTone;
  readonly line: string;
}

/** Whether a bot is in its server, or only waits for Discord's answer. */
export function botAnswersIn({
  state,
  refusal,
}: Pick<DiscordBot, "state" | "refusal">): boolean {
  return state === "live" || (state === "adding" && refusal === null);
}

/** Traycer is in the server, and its bots answer there as they should. */
export function discordStandsConnected(server: DiscordServer): boolean {
  return (
    server.state === "connected" &&
    server.reconnectingSince === null &&
    !server.answersAsTraycer
  );
}

/** How a server stands, in the row's one line. */
export function discordStanding(server: DiscordServer): DiscordStanding {
  const { botCount, name, reconnectingSince } = server;
  if (server.state === "removed")
    return { tone: "failed", line: `Removed from ${name}` };
  if (reconnectingSince !== null)
    return {
      tone: "busy",
      line: `Reconnecting since ${formatClockTime(Date.parse(reconnectingSince))}`,
    };
  if (server.answersAsTraycer)
    return { tone: "failed", line: `Bots answer as Traycer in ${name}` };
  const bots = botCount === 1 ? "1 bot" : `${String(botCount)} bots`;
  return {
    tone: "done",
    line: ["Connected", name, ...(botCount === 0 ? [] : [bots])].join(" · "),
  };
}

/** What Disconnect costs, or null where no bot is in the server. */
export function discordLeaving(server: DiscordServer): string | null {
  const { botCount, name, state } = server;
  if (state === "removed" || botCount === 0) return null;
  if (botCount === 1) return `1 bot leaves ${name}.`;
  const all = botCount === 2 ? "Both" : `All ${String(botCount)}`;
  return `${all} bots leave ${name}.`;
}

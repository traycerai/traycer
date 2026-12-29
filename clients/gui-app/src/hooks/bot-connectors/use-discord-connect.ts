import { useRef, useState } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type {
  DiscordBot,
  DiscordBotAdd,
  DiscordBotAddResponse,
  DiscordServer,
} from "@traycer/protocol/environment/connector-discord-bots";
import { attemptPhase } from "@/components/settings/environment/connector-attempt-status";
import {
  dismissFailedReturn,
  returnActions,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import {
  useDiscordAdd,
  useDiscordRemove,
} from "@/hooks/bot-connectors/use-bot-discord";
import type {
  DiscordPage,
  DiscordPageStart,
} from "@/hooks/bot-connectors/use-discord-page";

export interface DiscordAddRequest {
  readonly priorServers?: ReadonlyMap<string, boolean>;
  readonly bot: ConnectorBotKey;
  /** The bot's name in Traycer, which Discord's page shows. */
  readonly botName: string;
  /** The look a list gave, for a bot whose task is not open; else undefined. */
  readonly listed: ChatAppearance | null | undefined;
  /** Null: the person picks a server on Discord's page. */
  readonly server: Pick<DiscordServer, "serverId" | "name"> | null;
  /** The row it has already, or its wait for one. Null for a new one. */
  readonly rowId: string | null;
  /** Another name for that server. Null: the bot's own. */
  readonly name: string | null;
  /** Told where the add ended, once the server has said. */
  readonly onAnswered: ((ended: DiscordAddEnded) => void) | null;
}

/**
 * The server an add ended in, taken or refused. A refusal of a server picked on
 * Discord's page names it and gives no id.
 */
export interface DiscordAddEnded {
  readonly serverId: string | null;
  readonly serverName: string;
}

/** The one press that is under way, or that did not go through. */
export type DiscordWork =
  | {
      readonly kind: "add";
      /** `page`: the person is on Discord's page, or that trip failed. */
      readonly state: "sending" | "page" | "failed";
      readonly request: DiscordAddRequest;
    }
  | {
      readonly kind: "remove";
      readonly state: "sending" | "failed";
      readonly bot: ConnectorBotKey;
      readonly rowId: string;
    };

export interface DiscordConnect {
  /** The trip to Discord's page that is open in the environment. */
  readonly attempt: ReturnView | null;
  readonly work: DiscordWork | null;
  /** An answer is on its way, so no other press may start. */
  readonly busy: boolean;
  /** Adds a bot to a server, by way of Discord's page where Traycer isn't in it. */
  readonly add: (request: DiscordAddRequest) => void;
  /** Discord's page for a server that took a permission back, then the add again. */
  readonly allow: (
    request: DiscordAddRequest & {
      readonly server: Pick<DiscordServer, "serverId" | "name">;
      readonly rowId: string;
      readonly install: DiscordServer["install"];
    },
  ) => void;
  /**
   * Puts Traycer back into a server that removed it, with these bots: the
   * first by way of Discord's page, the others once Traycer is there again.
   */
  readonly addBack: (
    server: Pick<DiscordServer, "serverId" | "name">,
    bots: readonly [DiscordBot, ...DiscordBot[]],
  ) => void;
  /** Takes a bot out of a server, or ends its wait for an admin. */
  readonly remove: (bot: ConnectorBotKey, rowId: string) => Promise<boolean>;
  /** Ends the open trip, or drops the line of a failed one. */
  readonly endTrip: () => Promise<boolean>;
  /** Drops the line of a press that did not go through. */
  readonly clear: () => void;
}

type AddTarget = Pick<DiscordBotAdd, "serverId" | "waitingId">;

/** A bot keeps the name it had in the server. */
function nameToKeep({ name, title }: DiscordBot): string | null {
  return name === title ? null : name;
}

function tellEnded(
  { onAnswered, server }: DiscordAddRequest,
  answer: DiscordBotAddResponse | null,
): void {
  if (onAnswered === null || answer === null) return;
  if (answer.kind === "install_needed") return;
  onAnswered({
    serverId:
      answer.kind === "added" ? answer.serverId : (server?.serverId ?? null),
    serverName: answer.serverName,
  });
}

/**
 * How a bot gets into a Discord server, wherever that starts: the server is
 * asked first, Discord's page opens only where Traycer isn't in it yet, and
 * the server is asked again as soon as the person is back.
 */
export function useDiscordConnect(
  environmentId: string | null,
  page: DiscordPage,
): DiscordConnect {
  const adding = useDiscordAdd(environmentId);
  const removing = useDiscordRemove(environmentId);
  const [work, setWork] = useState<DiscordWork | null>(null);
  // Two presses in one frame both see the last render, so the state alone
  // would let the second one through.
  const sending = useRef<DiscordWork | null>(null);

  const begin = (started: DiscordWork): void => {
    sending.current = started;
    setWork(started);
  };
  /** A later press keeps its own line. */
  const settle = (started: DiscordWork, next: DiscordWork | null): void => {
    if (sending.current === started) sending.current = null;
    setWork((now) => (now === started ? next : now));
  };

  const send = async (
    request: DiscordAddRequest,
    target: AddTarget,
    returned: boolean,
    others: readonly DiscordBot[],
  ): Promise<void> => {
    const started: DiscordWork = { kind: "add", state: "sending", request };
    begin(started);
    const answer: DiscordBotAddResponse | null = await adding
      .mutateAsync({
        write: { ...request.bot, ...target, name: request.name },
        listed: request.listed,
      })
      .catch(() => null);
    if (answer?.kind === "install_needed" && !returned) {
      const { install, waitingId } = answer;
      settle(started, null);
      openPage(
        { ...request, rowId: waitingId },
        install && { install, state: "removed" },
        { serverId: null, waitingId },
        others,
      );
      return;
    }
    tellEnded(request, answer);
    if (answer?.kind === "added") {
      for (const other of others) {
        const { taskId, botOwnerKey, botChatId } = other;
        // One that doesn't come back says so in its own row.
        await adding
          .mutateAsync({
            write: {
              taskId,
              botOwnerKey,
              botChatId,
              serverId: answer.serverId,
              waitingId: null,
              name: nameToKeep(other),
            },
            listed: other.appearance ?? null,
          })
          .catch(() => null);
      }
    }
    // Every other answer is in the list by now. Discord's page has just been
    // answered, so it isn't opened a second time.
    const done = answer !== null && answer.kind !== "install_needed";
    settle(started, done ? null : { kind: "add", state: "failed", request });
  };

  const openPage = (
    request: DiscordAddRequest & { readonly rowId: string },
    there: DiscordPageStart["server"],
    target: AddTarget,
    others: readonly DiscordBot[],
  ): void => {
    const { bot, botName, name, rowId, server } = request;
    setWork({ kind: "add", state: "page", request });
    void page.open({
      server: there,
      trip: {
        bot,
        waitingId: rowId,
        priorServers: request.priorServers,
        botName: name ?? botName,
        serverId: server?.serverId ?? null,
      },
      onEnd: (end) => {
        if (end === "connected") {
          void send(request, target, true, others);
          return;
        }
        // `attempt` says itself why it failed. A cancelled one leaves the wait
        // on the server: Discord's page still offers to ask an admin, and that
        // lists it again.
        const next: DiscordWork | null =
          end === "failed" ? { kind: "add", state: "failed", request } : null;
        setWork((now) =>
          now?.kind === "add" && now.request.rowId === rowId ? next : now,
        );
      },
    });
  };

  /** A press starts from no line and no failed trip. */
  const startOver = (): boolean => {
    if (sending.current !== null) return false;
    if (page.attempt !== null) dismissFailedReturn(page.attempt);
    return true;
  };

  const endTrip = async (): Promise<boolean> => {
    const { attempt } = page;
    if (attempt === null) return true;
    if (attemptPhase(attempt) !== "failed")
      return returnActions(attempt).cancelAndWait();
    dismissFailedReturn(attempt);
    return true;
  };

  const remove: DiscordConnect["remove"] = async (bot, rowId) => {
    if (sending.current !== null) return false;
    const started: DiscordWork = {
      kind: "remove",
      state: "sending",
      bot,
      rowId,
    };
    begin(started);
    const gone = await removing.mutateAsync({ ...bot, id: rowId }).then(
      () => true,
      () => false,
    );
    settle(
      started,
      gone ? null : { kind: "remove", state: "failed", bot, rowId },
    );
    return gone;
  };

  return {
    attempt: page.attempt,
    work,
    busy: work?.state === "sending",
    add: (request) => {
      if (!startOver()) return;
      const { rowId, server } = request;
      void send(
        request,
        server === null
          ? { serverId: null, waitingId: rowId }
          : { serverId: server.serverId, waitingId: null },
        false,
        [],
      );
    },
    addBack: (server, [first, ...others]) => {
      if (!startOver()) return;
      const { taskId, botOwnerKey, botChatId, id, title } = first;
      void send(
        {
          bot: { taskId, botOwnerKey, botChatId },
          botName: title,
          listed: first.appearance ?? null,
          server,
          rowId: id,
          name: nameToKeep(first),
          onAnswered: null,
        },
        { serverId: server.serverId, waitingId: null },
        false,
        others,
      );
    },
    allow: ({ install, ...request }) => {
      if (!startOver()) return;
      openPage(
        request,
        { install, state: "connected" },
        { serverId: request.server.serverId, waitingId: null },
        [],
      );
    },
    remove,
    endTrip,
    clear: () => setWork(null),
  };
}

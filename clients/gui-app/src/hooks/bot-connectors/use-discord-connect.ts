import { useRef, useState } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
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
import { useDiscordPage } from "@/hooks/bot-connectors/use-discord-page";

export interface DiscordAddRequest {
  readonly bot: ConnectorBotKey;
  /** The bot's name in Traycer, which Discord's page shows. */
  readonly botName: string;
  /** Null: the person picks a server on Discord's page. */
  readonly server: Pick<DiscordServer, "serverId" | "name"> | null;
  /** The row that is tried again. Null for a new one. */
  readonly rowId: string | null;
  /** Another name for that server. Null: the bot's own. */
  readonly name: string | null;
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
  /** Waits that the person gave up on Discord's page. An admin may still finish one. */
  readonly givenUp: ReadonlySet<string>;
  /** Adds a bot to a server, by way of Discord's page where Traycer isn't in it. */
  readonly add: (request: DiscordAddRequest) => void;
  /** Discord's page for a server that took a permission back, then the add again. */
  readonly allow: (
    request: DiscordAddRequest & {
      readonly rowId: string;
      readonly install: DiscordServer["install"];
    },
  ) => void;
  /** Takes a bot out of a server, or ends its wait. */
  readonly remove: (bot: ConnectorBotKey, rowId: string) => Promise<void>;
  /** Ends the open trip, or drops the line of a failed one. Tells whether it is gone. */
  readonly endTrip: () => Promise<boolean>;
  /** Drops the line of a press that did not go through. */
  readonly clear: () => void;
}

/**
 * How a bot gets into a Discord server, wherever that starts: the server is
 * asked first, Discord's page opens only where Traycer isn't in it yet, and
 * the server is asked again as soon as the person is back.
 */
export function useDiscordConnect(
  environmentId: string | null,
): DiscordConnect {
  const adding = useDiscordAdd(environmentId);
  const removing = useDiscordRemove(environmentId);
  const page = useDiscordPage(environmentId);
  const [work, setWork] = useState<DiscordWork | null>(null);
  const [givenUp, setGivenUp] = useState<ReadonlySet<string>>(new Set());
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
    returned: boolean,
  ): Promise<void> => {
    const started: DiscordWork = { kind: "add", state: "sending", request };
    begin(started);
    const { bot, name, rowId, server } = request;
    const answer: DiscordBotAddResponse | null = await adding
      .mutateAsync({
        ...bot,
        serverId: server?.serverId ?? null,
        waitingId: server === null ? rowId : null,
        name,
      })
      .catch(() => null);
    if (answer?.kind === "install_needed" && !returned) {
      settle(started, null);
      openPage({ ...request, rowId: answer.waitingId }, answer.install);
      return;
    }
    // Every other answer is in the list by now. Discord's page has just been
    // answered, so it isn't opened a second time.
    const done = answer !== null && answer.kind !== "install_needed";
    settle(started, done ? null : { kind: "add", state: "failed", request });
  };

  const openPage = (
    request: DiscordAddRequest & { readonly rowId: string },
    install: DiscordServer["install"] | null,
  ): void => {
    const { botName, name, rowId } = request;
    setWork({ kind: "add", state: "page", request });
    void page.open({
      install,
      waiting: { rowId, botName: name ?? botName },
      onEnd: (end) => {
        if (end === "attempt_failed") return;
        if (end === "connected") {
          void send(request, true);
          return;
        }
        if (end === "failed") {
          setWork({ kind: "add", state: "failed", request });
          return;
        }
        setGivenUp((rows) => new Set(rows).add(rowId));
        setWork((now) =>
          now?.kind === "add" && now.request.rowId === rowId ? null : now,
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
    setWork(null);
    return true;
  };

  const remove: DiscordConnect["remove"] = async (bot, rowId) => {
    if (sending.current !== null) return;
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
  };

  return {
    attempt: page.attempt,
    work,
    busy: work?.state === "sending",
    givenUp,
    add: (request) => {
      if (startOver()) void send(request, false);
    },
    allow: ({ install, ...request }) => {
      if (startOver()) openPage(request, install);
    },
    remove,
    endTrip,
    clear: () => setWork(null),
  };
}

import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  GITHUB_BOT_COPY as COPY,
  githubBotConnectRequest,
} from "@traycer/protocol/environment/connector-github-bot";
import { connectorFailureLine } from "@traycer/protocol/environment/connector-list";
import {
  useGithubBotAdd,
  useGithubBotReachSave,
} from "@/hooks/bot-connectors/use-github-bot-writes";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { mentionWrite, type MentionService } from "../mention-model";
import {
  GithubAddFailedRow,
  GithubAskRow,
  GithubChannel,
} from "./github-channel";
import {
  githubBotRowView,
  type GithubBotReach,
  type GithubBotStanding,
} from "./github-bot-row-model";
import type { GithubChosenReach } from "./github-repositories-menu";
import {
  githubBotNames,
  githubMenuAccounts,
  useGithubBotReach,
  useGithubBotTriggers,
  useGithubConnector,
  useGithubInEnvironment,
} from "./use-github-bot";

/** GitHub in a bot's Channels: its row, or the press that adds it. */
export interface GithubInChannels {
  /** Null while the bot has nothing on GitHub. */
  readonly row: ReactNode;
  /** Null once it has, and for someone who can't edit the bot. */
  readonly add: (() => void) | null;
}

const NOTHING: GithubInChannels = { row: null, add: null };

interface GithubChannelArgs {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  /** The bot's own computer. */
  readonly hostId: string;
  /** Null where the server has no GitHub. */
  readonly service: MentionService | null;
  /** The bot's new name while it is typed, which an automatic name follows. */
  readonly title: string | null;
  readonly canEdit: boolean;
  /** Something else about the bot is being saved. */
  readonly locked: boolean;
  /** Its computer is gone: it can still be taken off GitHub. */
  readonly removalsOnly: boolean;
  /** Runs `then` once the panel that is open lets go. */
  readonly leave: (then: () => void) => void;
  /** Connects a GitHub account, and tells when one is. */
  readonly onConnect: (connected: () => void) => void;
}

export function useGithubChannel(args: GithubChannelArgs): GithubInChannels {
  const { bot, service, locked, canEdit, removalsOnly, leave } = args;
  const botId = botIdOf(bot);
  const [askingBot, setAskingBot] = useState<string | null>(null);
  const environment = useGithubInEnvironment(args.hostId, service !== null);
  const { canConnect } = environment;
  const person = useGithubConnector(
    environment.environmentId,
    service !== null && !canConnect,
  );
  const add = useGithubBotAdd(bot);
  const addSlot = useWriteSlot<string>();
  const stored = useGithubBotReach(bot, service);
  const reachSave = useGithubReachSave(bot, botId, service, stored);
  const triggers = useGithubBotTriggers(
    hasAccounts(service, environment.github) ? bot : null,
  );
  if (service === null || (removalsOnly && !service.answers)) return NOTHING;

  const adding = addSlot.holder === botId;
  const standing: GithubBotStanding = {
    github: environment.github,
    listed: service.installs.length > 0,
    environment: environment.name,
    names: githubBotNames(service, args.title),
    reach: reachShown(stored, { adding, saving: reachSave.pending }),
    triggers,
  };
  const view = githubBotRowView(standing);
  const put = (): void => {
    const release = addSlot.take(botId);
    if (release === null) return;
    void add
      .mutateAsync()
      .catch(() => undefined)
      .finally(release);
  };
  const connect = (): void =>
    leave(() =>
      args.onConnect(() => {
        environment.retry();
        put();
      }),
    );
  const pressFor = (connected: boolean, asks: boolean): (() => void) => {
    if (connected) return () => leave(put);
    return asks ? () => setAskingBot(botId) : connect;
  };
  if (view.kind === "reading") return NOTHING;
  if (view.kind === "addable") {
    const asks = !view.connected && !canConnect;
    return addable({
      canEdit,
      failed: add.isError
        ? { disabled: locked || adding, onRetry: put, onDismiss: add.reset }
        : null,
      ask:
        asks && askingBot === botId
          ? {
              line: askLine(person, environment.name),
              request: githubBotConnectRequest(environment.name),
              onDismiss: () => setAskingBot(null),
            }
          : null,
      press: pressFor(view.connected, asks),
    });
  }
  return {
    row: (
      <GithubChannel
        key={botId}
        bot={bot}
        botName={args.botName}
        standing={standing}
        view={view}
        accounts={githubMenuAccounts(service)}
        scopeKind={service.where?.optionsKind ?? "repo"}
        canEdit={canEdit}
        canConnect={canConnect}
        locked={locked}
        removalsOnly={removalsOnly}
        refused={reachSave.failed}
        leave={leave}
        onReach={reachSave.save}
        onRetry={environment.retry}
        onAccount={connect}
        onGiveUp={connect}
      />
    ),
    add: null,
  };
}

function botIdOf(bot: ConnectorBotKey): string {
  return `${bot.taskId}\0${bot.botOwnerKey}\0${bot.botChatId}`;
}

function sameReach(left: GithubBotReach, right: GithubChosenReach): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "everywhere" || right.kind === "everywhere") return true;
  return (
    left.repositories.length === right.repositories.length &&
    left.repositories.every((item) =>
      right.repositories.some(
        (other) =>
          other.installKey === item.installKey &&
          other.scopeKey === item.scopeKey,
      ),
    )
  );
}

/**
 * Tracks optimistic repository choices synchronously at each press so two
 * rapid presses before flush send one request, while consecutive distinct
 * choices keep the latest choice shown until it settles.
 */
function useGithubReachSave(
  bot: ConnectorBotKey,
  botId: string,
  service: MentionService | null,
  stored: GithubBotReach,
): {
  readonly pending: GithubChosenReach | null;
  readonly failed: boolean;
  readonly save: (reach: GithubChosenReach) => void;
} {
  const mutation = useGithubBotReachSave<GithubChosenReach>(bot);
  const [state, setState] = useState<{
    readonly botId: string;
    readonly pending: GithubChosenReach | null;
    readonly failed: boolean;
  }>({ botId, pending: null, failed: false });
  const latest = useRef<{
    botId: string;
    pending: GithubChosenReach | null;
    ticket: number;
  }>({ botId, pending: null, ticket: 0 });
  const active = state.botId === botId ? state : null;
  const save = (reach: GithubChosenReach): void => {
    if (service === null) return;
    const current =
      latest.current.botId === botId && latest.current.pending !== null
        ? latest.current.pending
        : (active?.pending ?? stored);
    if (sameReach(current, reach)) return;
    const write = reachWrite(bot, service, reach);
    if (write === null) return;
    const ticket = latest.current.ticket + 1;
    latest.current = { botId, pending: reach, ticket };
    setState({ botId, pending: reach, failed: false });
    void mutation
      .mutateAsync({ write, reach })
      .catch(() => {
        if (latest.current.botId === botId && latest.current.ticket === ticket)
          setState((shown) =>
            shown.botId === botId ? { ...shown, failed: true } : shown,
          );
      })
      .finally(() => {
        if (
          latest.current.botId === botId &&
          latest.current.ticket === ticket
        ) {
          latest.current = { botId, pending: null, ticket };
          setState((shown) =>
            shown.botId === botId ? { ...shown, pending: null } : shown,
          );
        }
      });
  };
  return {
    pending: active?.pending ?? null,
    failed: active?.failed ?? false,
    save,
  };
}

/** GitHub has an account for the bot, working or not. */
function hasAccounts(
  service: MentionService | null,
  github: GithubBotStanding["github"],
): boolean {
  if (service === null) return false;
  return (
    service.installs.length > 0 ||
    (typeof github !== "string" && github.accounts.length > 0)
  );
}

/** What is being written shows at once. */
function reachShown(
  stored: GithubBotReach,
  writes: {
    readonly adding: boolean;
    readonly saving: GithubChosenReach | null;
  },
): GithubBotReach {
  if (writes.adding && stored.kind === "removed") return { kind: "everywhere" };
  return writes.saving ?? stored;
}

/** GitHub for a bot that isn't there: the press that adds it, or what came of one. */
function addable(state: {
  readonly canEdit: boolean;
  readonly failed: ComponentProps<typeof GithubAddFailedRow> | null;
  readonly ask: ComponentProps<typeof GithubAskRow> | null;
  readonly press: () => void;
}): GithubInChannels {
  const { failed, ask } = state;
  if (!state.canEdit) return NOTHING;
  if (failed !== null)
    return { row: <GithubAddFailedRow {...failed} />, add: null };
  if (ask !== null) return { row: <GithubAskRow {...ask} />, add: null };
  return { row: null, add: state.press };
}

function askLine(person: string | null, environment: string | null): string {
  if (person !== null) return COPY.canConnect(person);
  return connectorFailureLine(
    { code: "environment_action_forbidden", reason: null, approvalUrl: null },
    { catalogueId: "github", name: "GitHub", environment },
  ).line;
}

function reachWrite(
  bot: ConnectorBotKey,
  service: MentionService,
  reach: GithubChosenReach,
) {
  const installKey = service.installs.at(0)?.installKey;
  if (installKey === undefined) return null;
  return mentionWrite(bot, "github", {
    identity: service.identity,
    installKey,
    state: reach.kind === "picked" ? "narrowed" : "everywhere",
    scopes: reach.kind === "picked" ? reach.repositories : [],
  });
}

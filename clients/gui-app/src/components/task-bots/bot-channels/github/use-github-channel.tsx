import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  GITHUB_BOT_COPY as COPY,
  githubBotConnectRequest,
} from "@traycer/protocol/environment/connector-github-bot";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import { connectorFailureLine } from "@traycer/protocol/environment/connector-list";
import { useGithubAccountPage } from "@/components/settings/environment/use-github-account-page";
import {
  useGithubBotAdd,
  useGithubBotReachSave,
  useGithubBotReread,
} from "@/hooks/bot-connectors/use-github-bot-writes";
import { useGithubConnect } from "@/hooks/environment/use-github-connect";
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
import type { GithubGiveUpFailure } from "./github-bot-row";
import type { GithubChosenReach } from "./github-repositories-menu";
import {
  githubBotNames,
  githubMenuAccounts,
  useGithubBotReach,
  useGithubBotTriggers,
  useGithubConnector,
  useGithubInEnvironment,
  type GithubInEnvironment,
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
  const reread = useGithubBotReread(bot);
  const accounts = useGithubAccountActs(environment, botId, reread);
  const add = useGithubAdd(bot, botId);
  const stored = useGithubBotReach(bot, service);
  const reachSave = useGithubReachSave(bot, botId, service, stored);
  const triggers = useGithubBotTriggers(
    hasAccounts(service, environment.github) ? bot : null,
  );
  if (service === null || (removalsOnly && !service.answers)) return NOTHING;

  const standing: GithubBotStanding = {
    github: environment.github,
    listed: service.installs.length > 0,
    environment: environment.name,
    botName: args.botName,
    names: githubBotNames(service),
    reach: reachShown(stored, {
      adding: add.pending,
      saving: reachSave.pending,
    }),
    triggers,
  };
  const view = githubBotRowView(standing);
  const connect = (connected: () => void): void =>
    leave(() =>
      args.onConnect(() => {
        environment.retry();
        connected();
      }),
    );
  const pressFor = (connected: boolean, asks: boolean): (() => void) => {
    if (connected) return () => leave(add.put);
    return asks ? () => setAskingBot(botId) : () => connect(add.put);
  };
  if (view.kind === "reading") return NOTHING;
  if (view.kind === "addable") {
    const asks = !view.connected && !canConnect;
    return addable({
      canEdit,
      locked,
      add,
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
  forgetSettled(add, stored);
  return {
    row: (
      <GithubChannel
        key={botId}
        bot={bot}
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
        onPanelClosed={reachSave.forget}
        onRetry={() => {
          environment.retry();
          void reread();
        }}
        // Connecting an account never puts back a bot that was removed.
        onConnect={() => connect(() => void reread())}
        onPage={accounts.open}
        onGiveUp={accounts.giveUp}
        notGivenUp={accounts.notGivenUp}
      />
    ),
    add: null,
  };
}

function botIdOf(bot: ConnectorBotKey): string {
  return `${bot.taskId}\0${bot.botOwnerKey}\0${bot.botChatId}`;
}

/** The press that puts the bot back on GitHub, and how the last one went. */
interface GithubAdd {
  readonly pending: boolean;
  readonly failed: boolean;
  readonly put: () => void;
  /** Drops what `failed` says. */
  readonly forget: () => void;
}

function useGithubAdd(bot: ConnectorBotKey, botId: string): GithubAdd {
  const mutation = useGithubBotAdd(bot);
  const slot = useWriteSlot<string>();
  const [failedBot, setFailedBot] = useState<string | null>(null);
  return {
    pending: slot.holder === botId,
    failed: failedBot === botId,
    put: () => {
      const release = slot.take(botId);
      if (release === null) return;
      setFailedBot(null);
      void mutation
        .mutateAsync()
        .catch(() => setFailedBot(botId))
        .finally(release);
    },
    forget: () => setFailedBot(null),
  };
}

/**
 * A bot that is on GitHub after all has no failed Add to tell about: a later
 * Remove would bring it back up.
 */
function forgetSettled(add: GithubAdd, stored: GithubBotReach): void {
  if (add.failed && !add.pending && stored.kind !== "removed") add.forget();
}

/** What a press does with one account. The connect window makes the trips. */
function useGithubAccountActs(
  { services, canConnect }: GithubInEnvironment,
  botId: string,
  reread: () => Promise<void>,
): {
  /** Opens the account's page on GitHub. */
  readonly open: (linkId: string, url: string) => void;
  /** Null while something else of GitHub's is under way. */
  readonly giveUp: ((linkId: string) => void) | null;
  readonly notGivenUp: GithubGiveUpFailure | null;
} {
  const [pressed, setPressed] = useState<string | null>(null);
  const connection = useGithubConnect(
    services,
    canConnect,
    botId,
    () => undefined,
  );
  const openPage = useGithubAccountPage(connection, async () => {
    await Promise.all([connection.reread(), reread()]);
  });
  const accountOf = (linkId: string): GithubConnectorAccount | undefined =>
    connection.row?.github.accounts.find((item) => item.linkId === linkId);
  return {
    open: (linkId, url) =>
      openPage(accountOf(linkId) ?? { linkId, accountLogin: null }, url),
    giveUp: connection.busy
      ? null
      : (linkId) => {
          const account = accountOf(linkId);
          if (account === undefined) return;
          setPressed(linkId);
          void connection.disconnect(account).then(reread);
        },
    notGivenUp:
      pressed === null || connection.message === null
        ? null
        : { linkId: pressed, reason: connection.message },
  };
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
  /** Drops what `failed` says. */
  readonly forget: () => void;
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
    forget: () =>
      setState((shown) => (shown.failed ? { ...shown, failed: false } : shown)),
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
  if (writes.saving !== null) return writes.saving;
  return writes.adding && stored.kind === "removed"
    ? { kind: "everywhere" }
    : stored;
}

/** GitHub for a bot that isn't there: the press that adds it, or what came of one. */
function addable(state: {
  readonly canEdit: boolean;
  readonly locked: boolean;
  readonly add: GithubAdd;
  readonly ask: ComponentProps<typeof GithubAskRow> | null;
  readonly press: () => void;
}): GithubInChannels {
  const { add, ask } = state;
  if (!state.canEdit) return NOTHING;
  if (add.failed)
    return {
      row: (
        <GithubAddFailedRow
          disabled={state.locked || add.pending}
          onRetry={add.put}
          onDismiss={add.forget}
        />
      ),
      add: null,
    };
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

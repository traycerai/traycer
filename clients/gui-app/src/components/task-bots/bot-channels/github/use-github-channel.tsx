import { toast } from "sonner";
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  GITHUB_BOT_COPY as COPY,
  githubBotConnectRequest,
} from "@traycer/protocol/environment/connector-github-bot";
import { connectorFailureLine } from "@traycer/protocol/environment/connector-list";
import { BotConnectorSettingsError } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useGithubBotAdd,
  useGithubUnread,
  useGithubBotReachSave,
  useGithubBotReread,
  type GithubBotAdd,
} from "@/hooks/bot-connectors/use-github-bot-writes";
import { mentionWrite, type MentionService } from "../mention-model";
import {
  GithubAddFailedRow,
  GithubAskRow,
  GithubChannel,
} from "./github-channel";
import {
  githubBotRowView,
  githubWorks,
  type GithubBotReach,
  type GithubBotStanding,
} from "./github-bot-row-model";
import type { GithubChosenReach } from "./github-repositories-menu";
import { GithubTripRow, GithubTripWindows } from "./github-trip-row";
import {
  githubBotNames,
  githubMenuAccounts,
  githubScopeKind,
  githubTriggerCounts,
  useGithubBotReach,
  useGithubEventTriggers,
  useGithubConnector,
  type GithubInEnvironment,
  useGithubInEnvironment,
} from "./use-github-bot";
import {
  useGithubTrip,
  type GithubTrip,
  type GithubTrips,
} from "./use-github-trip";

/** GitHub in a bot's Channels: its row, or the press that adds it. */
export interface GithubInChannels {
  readonly removalRead: "reading" | "failed" | "ready";
  readonly hasAccounts: boolean;
  /** Null while the bot has nothing on GitHub. */
  readonly row: ReactNode;
  /** Null once it has, and for someone who can't edit the bot. */
  readonly add: { readonly press: () => void; readonly held: boolean } | null;
  /** What GitHub asks on the way, over whatever is on screen. */
  readonly windows: ReactNode;
}

const NOTHING: GithubInChannels = {
  removalRead: "ready",
  hasAccounts: false,
  row: null,
  add: null,
  windows: null,
};

interface GithubChannelArgs {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  /** The bot's own computer. */
  readonly hostId: string;
  /** Null where the server has no GitHub. */
  readonly service: MentionService | null;
  readonly canEdit: boolean;
  /** False for a bot's owner who may not change what it is connected to. */
  readonly canChange: boolean;
  /** Something else about the bot is being saved. */
  readonly locked: boolean;
  /** Its computer is gone: it can still be taken off GitHub. */
  readonly removalsOnly: boolean;
  /** Runs `then` once the panel that is open lets go. */
  readonly leave: (then: () => void) => void;
  /**
   * Opens Connect in Settings where nothing can be connected here: it says
   * why, and tells when an account is connected there after all.
   */
  readonly onConnect: (connected: () => void) => void;
}

function removalRead({
  github,
  services,
}: GithubInEnvironment): GithubInChannels["removalRead"] {
  if (github === "reading" || services.fetchStatus === "fetching")
    return "reading";
  return github === "failed" || services.isError ? "failed" : "ready";
}

/**
 * GitHub for one bot. It holds a trip to GitHub, so it belongs where the bot's
 * window is and not in a tab of it, whose end would lose the trip.
 */
export function useGithubChannel(args: GithubChannelArgs): GithubInChannels {
  const { bot, service, locked, removalsOnly, leave } = args;
  const { canEdit, opens } = rowRights(args);
  const botId = botIdOf(bot);
  const [askingBot, setAskingBot] = useState<string | null>(null);
  const environment = useGithubInEnvironment(args.hostId, service !== null);
  const { connector } = environment;
  const canConnect = connector === "person" && !removalsOnly;
  const person = useGithubConnector(
    environment.environmentId,
    service !== null && connector === "other",
  );
  const reread = useGithubBotReread(bot);
  const add = useGithubBotAdd(bot);
  const trips = useGithubTrip(
    { services: environment.services, canConnect },
    botId,
    reread,
  );
  const stored = useGithubBotReach(bot, service, canEdit);
  useEffect(() => {
    // On GitHub after all: kept, the failed Add would come back with a Remove.
    if (add.failed && service !== null && stored.kind !== "removed")
      add.forget();
  });
  const reachSave = useGithubReachSave(bot, botId, service, stored);
  const triggers = useGithubEventTriggers(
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
    triggers: githubTriggerCounts(triggers),
  };
  const view = githubBotRowView(standing);
  const connectInSettings = (connected: () => void): void =>
    args.onConnect(() => {
      environment.retry();
      connected();
    });
  /** Taken at a press, for once an account is connected. */
  const whenConnected = (): (() => void) =>
    canEdit ? add.whenConnected() : () => void reread();
  const connect = (): void => (trips.add ?? connectInSettings)(whenConnected());
  const trip = tripTold(trips, {
    works: githubWorks(environment.github),
    removed: stored.kind === "removed",
  });
  const windows = removalsOnly ? null : (
    <GithubTripWindows
      source={environment.source}
      connection={trips.connection}
    />
  );
  const pressFor = (connected: boolean, asks: boolean): (() => void) => {
    if (connected) return () => leave(add.put);
    return asks ? () => setAskingBot(botId) : () => leave(connect);
  };
  const onAdd = trips.add === null ? null : connect;
  const onGoOn: ComponentProps<typeof GithubTripRow>["onGoOn"] = (
    refused,
    action,
  ) => trips.goOn(refused, action, whenConnected());
  if (view.kind === "reading")
    return { ...NOTHING, removalRead: "reading", windows };
  if (view.kind === "addable") {
    if (trip !== null)
      return {
        removalRead: "ready",
        hasAccounts: false,
        row: (
          <GithubTripRow
            trip={trip}
            trips={trips}
            locked={locked}
            environment={environment.name}
            onAdd={onAdd}
            onGoOn={onGoOn}
            menu={null}
          />
        ),
        add: null,
        windows,
      };
    const asks = !view.connected && connector === "other";
    return {
      removalRead: "ready",
      hasAccounts: false,
      ...addable({
        may: { edit: args.canEdit, change: args.canChange },
        connected: view.connected,
        locked,
        add,
        ask: askShown(
          asks && askingBot === botId,
          person,
          environment.name,
          () => setAskingBot(null),
        ),
        press: pressFor(view.connected, asks),
        held: !view.connected && trips.busy,
      }),
      windows,
    };
  }
  return {
    removalRead: removalRead(environment),
    hasAccounts: hasAccounts(service, environment.github),
    row: (
      <GithubChannel
        key={botId}
        bot={bot}
        standing={standing}
        view={view}
        triggers={triggers}
        accounts={githubMenuAccounts(service)}
        scopeKind={githubScopeKind(service)}
        canEdit={canEdit}
        opens={opens}
        canConnect={canConnect}
        locked={locked}
        removalsOnly={removalsOnly}
        refusal={reachSave.refusal}
        leave={leave}
        onReach={reachSave.save}
        onPanelClosed={reachSave.forget}
        onRetry={() => {
          environment.retry();
          void reread();
        }}
        trips={trips}
        trip={trip}
        onConnect={(linkId, action) =>
          leave(() => {
            if (trips.act !== null) trips.act(linkId, action);
            else connectInSettings(() => void reread());
          })
        }
        onAdd={onAdd}
        onReconnect={connect}
        onGoOn={onGoOn}
      />
    ),
    add: null,
    windows,
  };
}

/** Who may not change what the bot is connected to can still see it. */
function rowRights({ canEdit, canChange, removalsOnly }: GithubChannelArgs) {
  return { canEdit: canEdit && canChange, opens: canEdit && !removalsOnly };
}

/**
 * The connection the row tells about. Beside an account that works, and for a
 * bot that was removed, that is only one asked for here.
 */
function tripTold(
  trips: GithubTrips,
  bot: { readonly works: boolean; readonly removed: boolean },
): GithubTrip | null {
  return trips.own || !(bot.works || bot.removed) ? trips.trip : null;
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
  /** Why the last choice wasn't stored. Null when it was. */
  readonly refusal: string | null;
  readonly save: (reach: GithubChosenReach) => void;
  /** Drops what `refusal` says. */
  readonly forget: () => void;
} {
  const unread = useGithubUnread(bot);
  const mutation = useGithubBotReachSave<GithubChosenReach>(bot);
  const [state, setState] = useState<{
    readonly botId: string;
    readonly pending: GithubChosenReach | null;
    readonly refusal: string | null;
  }>({ botId, pending: null, refusal: null });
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
    setState({ botId, pending: reach, refusal: null });
    void mutation
      .mutateAsync({ write, reach })
      .catch((error: unknown) => {
        if (latest.current.botId !== botId || latest.current.ticket !== ticket)
          return;
        if (unread()) {
          toast.error(COPY.saveFailed);
          return;
        }
        setState((shown) =>
          shown.botId === botId
            ? { ...shown, refusal: reachRefusal(error) }
            : shown,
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
    refusal: active?.refusal ?? null,
    save,
    forget: () =>
      setState((shown) =>
        shown.refusal === null ? shown : { ...shown, refusal: null },
      ),
  };
}

function reachRefusal(error: unknown): string {
  return error instanceof BotConnectorSettingsError &&
    error.failure.kind === "binding_limit"
    ? COPY.tooManyRepositories
    : COPY.saveFailed;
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
  readonly may: { readonly edit: boolean; readonly change: boolean };
  /** Whether an account works already. */
  readonly connected: boolean;
  readonly locked: boolean;
  readonly add: GithubBotAdd;
  readonly ask: ComponentProps<typeof GithubAskRow> | null;
  readonly press: () => void;
  /** Something of GitHub's is under way that isn't told about here. */
  readonly held: boolean;
}): Pick<GithubInChannels, "row" | "add"> {
  const { add, ask, press, held } = state;
  // Connecting GitHub, or asking for it, changes nothing about the bot.
  const { edit, change } = state.may;
  if (!edit || (state.connected && !change)) return { row: null, add: null };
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
  return { row: null, add: { press, held } };
}

/** Who can connect GitHub and what to ask them, once the person pressed for it. */
function askShown(
  pressed: boolean,
  person: string | null,
  environment: string | null,
  onDismiss: () => void,
): ComponentProps<typeof GithubAskRow> | null {
  if (!pressed) return null;
  return {
    line: askLine(person, environment),
    request: githubBotConnectRequest(environment),
    onDismiss,
  };
}

function askLine(person: string | null, environment: string | null): string {
  if (person !== null) return COPY.canConnect(person);
  return connectorFailureLine(
    { code: "environment_action_forbidden", reason: null, approvalUrl: null },
    { catalogueId: "github", name: "GitHub", environment, connectorsUrl: null },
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

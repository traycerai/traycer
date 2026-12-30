import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { toast } from "sonner";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  TeamsAppChoices,
  TeamsAppState,
  TeamsConnection,
} from "@traycer/protocol/environment/connector-teams-app";
import { attemptPhase } from "@/components/settings/environment/connector-attempt-status";
import {
  dismissFailedReturn,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { usePickedTeamLabel } from "@/components/settings/environment/team-pick-label";
import { teamsRequestText } from "@/components/settings/environment/teams-request";
import { useTeamsConnect } from "@/components/settings/environment/use-teams-connect";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotTeamsChoicesQuery,
  useTeamsNamePoll,
  type BotTeamsApp,
  type TeamsAppWrite,
} from "@/hooks/bot-connectors/use-bot-teams-app";
import {
  useTeamsConnectionChange,
  useTeamsConnectionQuery,
} from "@/hooks/environment/use-teams-connection";
import { useOpenLink } from "@/lib/links/open-link";
import {
  beginTeamsAdding,
  endTeamsAdding,
  useTeamsAdding,
} from "@/stores/task-bots/teams-adding-store";
import { useBotServiceNeedsStore } from "@/stores/task-bots/bot-service-needs-store";
import {
  fitsTeams,
  teamsRow,
  type ConnectedTeamsApp,
  type OwnTeamsAppState,
  type TeamsRow,
  type TeamsRowInput,
  type TeamsRowStep,
} from "./teams-row";
import {
  useServiceNameEditor,
  type ServiceNameEditor,
} from "./service-name-dialog";
import { TEAMS_ROW_COPY as COPY } from "./teams-row-copy";

/** The list of teams: to add the bot with, or to change where it is. */
export type TeamsPanelKind = "add" | "change";

export interface TeamsRowControl {
  readonly nameEditor: ServiceNameEditor;
  /** Null while Teams is one of the services the bot can be added to. */
  readonly row: TeamsRow | null;
  /** The connected app itself, even while all of its teams are still adding. */
  readonly connectedApp: ConnectedTeamsApp | null;
  /** The browser trip that connects Teams, while this bot waits for it. */
  readonly trip: ReturnView | null;
  readonly copyTripRequest: (() => void) | null;
  /** Dismisses a trip that failed. */
  readonly dismissTrip: () => void;
  /** The first read failed, so nothing is known of the bot in Teams. */
  readonly unread: { readonly retry: () => void } | null;
  /**
   * Adds the bot to Teams, or tells somebody who may not add it whom to ask.
   * Null while the server says nothing of an app for this bot alone.
   */
  readonly add: (() => void) | null;
  /** Whether `add` leads on: the person may add the bot, or can ask somebody. */
  readonly canAdd: boolean;
  /** Does what a press asks for, and tells whether it went through. */
  readonly run: (step: TeamsRowStep) => Promise<boolean>;
  /** Something the row asked for hasn't answered. */
  readonly busy: boolean;
  /** Writes under way, oldest first. */
  readonly pending: BotTeamsApp["pending"];
  readonly panel: TeamsPanelKind | null;
  readonly openPanel: (kind: TeamsPanelKind) => void;
  readonly closePanel: () => void;
  readonly choices: UseQueryResult<TeamsAppChoices>;
  /** The bot's app can only be taken away. */
  readonly removalsOnly: boolean;
  /**
   * Traycer can't take the bot out of Teams: its app stays there, and its
   * teams can't be changed from here.
   */
  readonly appStays: boolean;
}

export interface TeamsAppReach {
  readonly reading: boolean;
  readonly makerMissing: boolean;
  readonly appStays: boolean;
}

type TeamsRowControlArgs = {
  readonly teamsApp: BotTeamsApp;
  readonly reach: TeamsAppReach;
  readonly bot: ConnectorBotKey;
  /** The bot as saved. */
  readonly named: TeamsRowInput["bot"];
  readonly canEdit: boolean;
  /** The bot's computer is gone. */
  readonly removalsOnly: boolean;
  /** Channels where the bot hears everything, for the connected status line. */
  readonly everythingIn: readonly string[];
  /** The list of teams that is open from the start. */
  readonly openedPanel: TeamsPanelKind | null;
  readonly onOpenPanel: () => void;
  /** Shows the list of teams to add the bot with elsewhere. Null: here. */
  readonly onPick: (() => void) | null;
  readonly onRename: () => void;
  /** Only Edit bot offers the name editor. */
  readonly nameEditorDisabled?: boolean;
};

/**
 * An administrator said yes or no, and a person has to go on. The bot then has
 * a row even where nobody pressed Teams for it in this app.
 */
function useAdminAnswered(bot: ConnectorBotKey): boolean {
  return useBotServiceNeedsStore(({ byTask }) =>
    (byTask.get(bot.taskId) ?? []).some(
      ({ chatId, provider, reason }) =>
        chatId === bot.botChatId &&
        provider === "teams" &&
        (reason === "approved" || reason === "turned_down"),
    ),
  );
}

/** Whether Teams has a row here, instead of being a service to add. */
export function teamsRowShown(teams: TeamsRowControl): boolean {
  return teams.row !== null || teams.trip !== null || teams.unread !== null;
}

function ownState(teamsApp: BotTeamsApp): OwnTeamsAppState | null {
  const app = teamsApp.query.data?.teamsApp;
  return app === undefined || app.state === "unavailable" ? null : app;
}

function hasApp(app: OwnTeamsAppState | null): boolean {
  return app !== null && "installKey" in app;
}

/** Connected with full access, and the row isn't about anything else. */
function picksTeams(row: TeamsRow | null): boolean {
  return row?.action?.step.kind === "pick" && row.end?.step.kind === "leave";
}

/** Connected with less access, the bot goes to the administrator by itself. */
function goesInByItself(
  app: OwnTeamsAppState | null,
  { bot, failed, refusalSeen }: TeamsRowAbout,
): boolean {
  return (
    app?.state === "none" &&
    app.access === "each" &&
    (app.refusal === null || refusalSeen) &&
    failed === null &&
    fitsTeams(bot.name)
  );
}

/** The environment Teams is connected for, and whether this bot is being added there. */
function useBotEnvironment(args: TeamsRowControlArgs) {
  const { bot } = args;
  // The answer carries it, so the row still shows when the computer is gone.
  const environmentId = args.teamsApp.query.data?.environmentId ?? null;
  const environment = usePickedTeamLabel(environmentId ?? "");
  const adding = useTeamsAdding(environmentId, bot);
  return {
    environmentId,
    environment,
    adding,
    begin:
      environmentId === null
        ? null
        : () => beginTeamsAdding(environmentId, bot),
    leave: () => {
      if (environmentId !== null) endTeamsAdding(environmentId, bot);
    },
  };
}

export function teamsAppStays(
  app: TeamsAppState | null,
  connection: TeamsConnection | undefined,
): boolean {
  if (app?.state !== "connected") return false;
  return (
    app.access === "each" ||
    connection?.state === "unavailable" ||
    (connection?.state === "connected" && connection.signIn !== null)
  );
}

/** The last answer holds during a refresh and after a failed read. */
export function useTeamsAppReach(teamsApp: BotTeamsApp): TeamsAppReach {
  const app = ownState(teamsApp);
  const held = hasApp(app);
  const environmentId = teamsApp.query.data?.environmentId ?? null;
  const { data, isFetching } = useTeamsConnectionQuery(
    held ? environmentId : null,
  );
  const makerMissing = held && data?.state === "unavailable";
  return {
    reading: held && isFetching,
    makerMissing,
    appStays: teamsAppStays(app, data),
  };
}

type TeamsRowAbout = Omit<TeamsRowInput, "app" | "noTeams">;

/** Somebody who may not add the bot reads whom to ask after a press on Teams. */
function tellsWhomToAsk(app: OwnTeamsAppState, about: TeamsRowAbout): boolean {
  return (
    !hasApp(app) &&
    teamsRow({ ...about, app, adding: true, noTeams: null }) !== null
  );
}

/** The row, and the teams to choose from while it asks for them. */
function useRowWithTeams(args: {
  readonly app: OwnTeamsAppState | null;
  readonly about: TeamsRowAbout;
  readonly bot: ConnectorBotKey;
  readonly trip: ReturnView | null;
  readonly opened: TeamsPanelKind | null;
  /** The list of teams is shown here. */
  readonly listed: boolean;
}) {
  const { app, about, listed } = args;
  const rowWith = (noTeams: TeamsRowInput["noTeams"]) =>
    app === null ? null : teamsRow({ ...about, app, noTeams });
  const picks = listed && args.trip === null && picksTeams(rowWith(null));
  const opened = about.removalsOnly ? null : args.opened;
  const choices = useBotTeamsChoicesQuery(args.bot, picks || opened !== null);
  const noTeams =
    choices.data?.choices.length === 0 ? { ofName: choices.data.ofName } : null;
  const adds = picks && noTeams === null;
  const panel: TeamsPanelKind | null = adds ? "add" : opened;
  return { row: rowWith(noTeams), choices, adds, panel };
}

function connectedAppOf(
  app: OwnTeamsAppState | null,
  row: TeamsRow | null,
): ConnectedTeamsApp | null {
  return app?.state === "connected" && !row?.cancelling ? app : null;
}

function unreadOf(
  app: OwnTeamsAppState | null,
  query: BotTeamsApp["query"],
): TeamsRowControl["unread"] {
  if (app !== null || !query.isError || !isBotConnectorOutage(query.error))
    return null;
  return { retry: () => void query.refetch() };
}

/** What happens to a bot that is being added without another press. */
function useAddingGoesOn(args: {
  readonly app: OwnTeamsAppState | null;
  /** When `app` was read. */
  readonly readAt: number;
  /** No newer read is on its way, and the last one didn't fail. */
  readonly settled: boolean;
  readonly about: TeamsRowAbout;
  readonly adding: boolean;
  readonly mayAdd: boolean;
  readonly trip: ReturnView | null;
  readonly submit: () => void;
  readonly leave: () => void;
}): { readonly again: () => void } {
  const { app, readAt, about, adding, trip } = args;
  const onTrip = trip !== null;
  const sendsIn =
    adding &&
    args.mayAdd &&
    !onTrip &&
    about.pending.length === 0 &&
    goesInByItself(app, about);
  const sentIn = useRef(false);
  const submit = useEffectEvent(() => {
    if (sentIn.current) return;
    sentIn.current = true;
    args.submit();
  });
  useEffect(() => {
    if (sendsIn) submit();
  }, [sendsIn]);

  const added = adding && hasApp(app);
  const nothingAsked =
    adding &&
    !onTrip &&
    args.settled &&
    app?.state === "not_connected" &&
    app.askName === null;
  // A trip can end as a request to an administrator, and only a read after its
  // end says so. The broker reads the rows before it ends the trip, so a request
  // withdrawn at that moment shows on the next read.
  const readOnTrip = useRef<number | null>(null);
  useEffect(() => {
    if (onTrip) readOnTrip.current = readAt;
  }, [onTrip, readAt]);
  const leave = useEffectEvent(args.leave);
  useEffect(() => {
    if (added || (nothingAsked && readAt !== readOnTrip.current)) leave();
  }, [added, nothingAsked, readAt]);

  // A trip that was cancelled ends here, unless there is a request to go back to.
  const phase = trip === null ? null : attemptPhase(trip);
  const lastPhase = useRef(phase);
  const cancelled = useEffectEvent(() => {
    if (app?.state === "not_connected") args.leave();
  });
  useEffect(() => {
    if (phase === null && lastPhase.current === "cancelling") cancelled();
    lastPhase.current = phase;
  }, [phase]);

  return {
    again: () => {
      sentIn.current = false;
    },
  };
}

/** Dispatches one press on a Teams row. */
async function runTeamsStep(
  step: TeamsRowStep,
  actions: {
    readonly startTrip: (
      approval: Extract<TeamsRowStep, { readonly kind: "trip" }>["approval"],
    ) => void;
    readonly pick: () => void;
    readonly rename: () => void;
    readonly open: (url: string) => void;
    readonly write: (write: TeamsAppWrite) => Promise<boolean>;
    readonly leave: () => void;
    readonly cancelConnection: () => Promise<boolean>;
  },
): Promise<boolean> {
  switch (step.kind) {
    case "trip":
      actions.startTrip(step.approval);
      return true;
    case "pick":
      actions.pick();
      return true;
    case "rename":
      actions.rename();
      return true;
    case "open":
      actions.open(step.url);
      return true;
    case "write":
      return actions.write(step.write);
    case "leave":
      actions.leave();
      return true;
    case "cancel-connection":
      return actions.cancelConnection();
  }
}

function useTeamsNameEditor(
  args: TeamsRowControlArgs,
  app: OwnTeamsAppState | null,
  mayEdit: boolean,
  onConnect: () => void,
) {
  const { bot, nameEditorDisabled, teamsApp } = args;
  const nameEditor = useServiceNameEditor({
    bot,
    provider: "teams",
    installKey:
      nameEditorDisabled !== undefined && mayEdit && app?.state === "connected"
        ? app.installKey
        : null,
    disabled: nameEditorDisabled !== false || teamsApp.pending.length > 0,
    onConnect,
  });
  // A reader has only the applied name. Preserve title comparison on older
  // servers where no separate choice could have been saved.
  const wantedName = nameEditor.unsupported
    ? args.named.name
    : (nameEditor.name?.name ?? null);
  useTeamsNamePoll(teamsApp.query, nameEditor.refusal ? null : wantedName);
  return { nameEditor, wantedName };
}

/** What a bot's Teams row shows, and what each press on it does. */
export function useTeamsRow(args: TeamsRowControlArgs): TeamsRowControl {
  const { teamsApp, bot, named, canEdit } = args;
  const { pending, failed, query } = teamsApp;
  const app = ownState(teamsApp);
  const answered = useAdminAnswered(bot);
  const { environmentId, environment, adding, begin, leave } =
    useBotEnvironment(args);
  const { makerMissing, appStays } = args.reach;
  const removalsOnly = args.removalsOnly || makerMissing;
  const mayAdd = canEdit && !removalsOnly;
  const connect = useTeamsConnect({
    environmentId,
    canEdit: mayAdd,
    botAddress: query.data?.botAddress ?? null,
    requestText: (request) =>
      teamsRequestText(request, {
        bot: named,
        approved: false,
        cannotAdd: null,
      }),
  });
  const change = useTeamsConnectionChange(useLiveFlag(canEdit));
  const openLink = useOpenLink();
  const [refusalSeen, setRefusalSeen] = useState(false);
  // Not kept as `adding` is, which adds the bot once this person may.
  const [asking, setAsking] = useState(false);
  const [opened, setOpened] = useState<TeamsPanelKind | null>(args.openedPanel);

  const trip = adding && mayAdd ? connect.view : null;
  const { nameEditor, wantedName } = useTeamsNameEditor(
    args,
    app,
    mayAdd,
    () => {
      begin?.();
      connect.start("sign_in");
    },
  );
  const about: TeamsRowAbout = {
    bot: named,
    wantedName,
    environment,
    canEdit,
    removalsOnly,
    adding: adding || (asking && !mayAdd),
    answered,
    pending,
    failed,
    refusalSeen,
    everythingIn: args.everythingIn,
  };
  const { row, choices, adds, panel } = useRowWithTeams({
    app,
    about,
    bot,
    trip,
    opened,
    listed: args.onPick === null,
  });

  const connectedApp = connectedAppOf(app, row);
  const write = async (wanted: TeamsAppWrite): Promise<boolean> => {
    setRefusalSeen(false);
    // The list of teams to add closes with Add; the one to change stays open.
    setOpened((kind) =>
      kind === "add" || wanted.op === "disconnect" ? null : kind,
    );
    if (wanted.op === "disconnect") leave();
    const sent = await teamsApp.send(wanted);
    // Cancel can queue behind an add that has yet to return its install key.
    if (!sent && (hasApp(app) || wanted.op === "disconnect"))
      toast.error(COPY.changeFailed);
    return sent;
  };
  const { again } = useAddingGoesOn({
    app,
    readAt: query.dataUpdatedAt,
    settled: query.fetchStatus === "idle" && !query.isError,
    about,
    adding,
    mayAdd,
    trip,
    // The bot's row in Edit bot and the one in its chat both go on here.
    submit: () => {
      if (!teamsApp.sending()) void write({ op: "submit" });
    },
    leave,
  });
  const leaveUnconnected = () => {
    if (app?.state === "not_connected") leave();
  };
  const openPanel = (kind: TeamsPanelKind) => {
    args.onOpenPanel();
    setOpened(kind);
  };
  const add = () => {
    args.onOpenPanel();
    if (!mayAdd) {
      setAsking(true);
      return;
    }
    begin?.();
    teamsApp.forgetFailed();
    setRefusalSeen(true);
    again();
    if (app?.state === "not_connected" && app.askName === null)
      connect.start("full");
  };
  const cancelConnection = async (): Promise<boolean> => {
    if (environmentId === null) return false;
    try {
      await change.mutateAsync({
        environmentId,
        change: { action: "cancel" },
      });
      return true;
    } catch {
      toast.error(COPY.changeFailed);
      return false;
    }
  };
  const run = (step: TeamsRowStep) =>
    runTeamsStep(step, {
      startTrip: (approval) => {
        begin?.();
        connect.start(approval);
      },
      pick: () => {
        if (args.onPick === null) {
          openPanel("add");
          return;
        }
        // From this press on the bot is being added, in Edit bot too.
        if (!hasApp(app)) begin?.();
        args.onPick();
      },
      rename: args.onRename,
      open: (url) =>
        void openLink(
          url,
          url === connectedApp?.openUrl ? "service" : "app",
          null,
        ),
      write,
      leave: () => {
        setAsking(false);
        leave();
      },
      cancelConnection,
    });

  return {
    row,
    nameEditor,
    connectedApp,
    trip,
    copyTripRequest: connect.copyRequest,
    dismissTrip: () => {
      if (trip === null) return;
      dismissFailedReturn(trip);
      leaveUnconnected();
    },
    unread: unreadOf(app, query),
    add: begin !== null && app !== null ? add : null,
    canAdd: mayAdd || (app !== null && tellsWhomToAsk(app, about)),
    run,
    pending,
    busy: pending.length > 0 || change.isPending,
    panel,
    openPanel,
    closePanel: () => {
      setOpened(null);
      if (adds) leave();
    },
    choices,
    removalsOnly,
    appStays,
  };
}

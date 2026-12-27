import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { MessageSquare } from "lucide-react";
import {
  connectorServiceConnection,
  type EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { JIRA_APP_COPY } from "@traycer/protocol/environment/connector-jira-app";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import {
  JiraAppsLeft,
  JiraSites,
} from "@/components/task-bots/bot-channels/jira-app-channel";
import {
  jiraAppCancel,
  jiraAppNext,
  jiraAppOnItsWay,
  jiraAppRefused,
  jiraAppStanding,
  useJiraAppActions,
} from "@/components/task-bots/bot-channels/jira-app-view";
import { ServiceRowActions } from "@/components/task-bots/bot-channels/service-row";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  jiraAppStands,
  useBotJiraApp,
  useJiraAppWatch,
  type BotJiraApp,
} from "@/hooks/bot-connectors/use-bot-jira-app";
import {
  jiraAppsPages,
  useJiraAppBotsQuery,
  type JiraAppBot,
} from "@/hooks/bot-connectors/use-jira-app-bots-query";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useConfigurationMcpServersReading } from "@/hooks/environment/team/use-mcp-servers";
import { chatMascot } from "@/lib/task-bots/mascot-mark";
import { NewBotLine } from "./add-to-bot-picker";
import { useConfigurationIsPersonal } from "./configuration-source";
import { StoppingBots } from "./connector-bots";
import { canConnectTools, type ConnectorListing } from "./connector-list-model";
import { ConnectorLine } from "./connector-list-row";
import { jiraBotsOf } from "./connector-selection";
import { useConfigurationName } from "./mcp-servers-model";
import { disconnectReach } from "./mcp-skills-copy";
import { useNewBotWindow } from "./new-bot-context";
import { TeamReadFailed } from "./team-read-failed";

const MAY_CHANGE = { add: true, remove: true };

function useJiraAppOf(bot: JiraAppBot): BotJiraApp {
  const { taskId, botOwnerKey, botChatId, canEdit } = bot;
  const appearance = bot.appearance ?? null;
  return useBotJiraApp({
    bot: { taskId, botOwnerKey, botChatId },
    saved: { appearance, look: chatMascot(botChatId, appearance) },
    canEdit,
  });
}

function BotLook({ bot }: { readonly bot: JiraAppBot }): ReactNode {
  return (
    <BotMascot
      chatId={bot.botChatId}
      appearance={bot.appearance ?? null}
      taskId={bot.taskId}
      size="sm"
    />
  );
}

/** The press that asked which bot should be in Jira. */
export interface JiraBotAsked {
  /** The listing it was pressed on. */
  readonly key: string;
  readonly opener: HTMLElement;
}

export function AskedJiraBot(props: {
  readonly asked: JiraBotAsked | null;
  readonly canEdit: boolean;
  readonly viewAllowed: boolean;
  readonly accessRefused: boolean;
  readonly environmentId: string | null;
  readonly listings: readonly ConnectorListing[];
  /** They are read, and no new read is on its way that could change them. */
  readonly listingsSettled: boolean;
  /** Null while the list it needs can't be read. */
  readonly onConnectTools:
    | ((listing: ConnectorListing, opener: HTMLElement) => void)
    | null;
  readonly onClose: () => void;
}): ReactNode {
  const { asked, environmentId, onConnectTools, onClose } = props;
  if (
    asked === null ||
    !props.canEdit ||
    !props.viewAllowed ||
    props.accessRefused ||
    environmentId === null
  )
    return null;
  const listing = props.listings.find(({ key }) => key === asked.key);
  const offersTools = listing !== undefined && canConnectTools(listing);
  const onlyBots =
    props.listingsSettled &&
    listing?.service !== undefined &&
    !listing.blocked &&
    !offersTools;
  return (
    <AddBotToJiraDialog
      environmentId={environmentId}
      opener={asked.opener}
      onConnectTools={
        onConnectTools !== null && offersTools
          ? () => {
              onClose();
              onConnectTools(listing, asked.opener);
            }
          : null
      }
      onlyBots={onlyBots}
      onClose={onClose}
    />
  );
}

/** Asks which bot should be in Jira, then puts it there. */
function AddBotToJiraDialog(props: {
  readonly environmentId: string;
  readonly opener: HTMLElement;
  /** Today's sign-in, for the tools alone. Null where it can't start now. */
  readonly onConnectTools: (() => void) | null;
  /** The tools are no answer here, as far as the page has read. */
  readonly onlyBots: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const { environmentId, opener, onClose } = props;
  const newBot = useNewBotWindow();
  // The page isn't told when it starts to read its servers again.
  const readingServers = useConfigurationMcpServersReading();
  const onlyBots = props.onlyBots && !readingServers;
  const [adding, setAdding] = useState<JiraAppBot | null>(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        returnFocusTo={props.opener}
        aria-describedby={undefined}
        className="sm:max-w-lg"
      >
        {adding === null ? (
          <PickBot
            environmentId={environmentId}
            onConnectTools={props.onConnectTools}
            onlyBots={onlyBots}
            onPicked={setAdding}
            onNewBot={
              newBot === null
                ? null
                : () => {
                    onClose();
                    newBot.open({
                      environmentId,
                      message: "Add yourself to Jira",
                      opener,
                    });
                  }
            }
            onClose={onClose}
          />
        ) : (
          <AddingBot bot={adding} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PickBot(props: {
  readonly environmentId: string;
  readonly onConnectTools: (() => void) | null;
  readonly onlyBots: boolean;
  readonly onPicked: (bot: JiraAppBot) => void;
  /** Null where a new bot can't be made from here. */
  readonly onNewBot: (() => void) | null;
  readonly onClose: () => void;
}): ReactNode {
  const { onConnectTools, onNewBot } = props;
  const read = useJiraAppBotsQuery(props.environmentId);
  const bots = (read.data ?? []).filter(
    ({ canEdit, jiraApp: { state } }) =>
      canEdit && state !== "connected" && state !== "unavailable",
  );
  const offersNew = onNewBot !== null && read.data !== undefined;
  // A new bot is all there is to press. Bots kept from an earlier read may lack
  // the one just made, so the question waits for the fresh ones.
  const straightToNew =
    offersNew &&
    props.onlyBots &&
    bots.length === 0 &&
    read.isSuccess &&
    !read.isFetching;
  const goStraightToNew = useEffectEvent(() => onNewBot?.());
  useEffect(() => {
    if (straightToNew) goStraightToNew();
  }, [straightToNew]);
  const offersRow = bots.length > 0 || offersNew || onConnectTools !== null;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{JIRA_APP_COPY.whichBot}</DialogTitle>
      </DialogHeader>
      {read.isPending ? <MutedAgentSpinner /> : null}
      {read.isError ? (
        <TeamReadFailed
          message={JIRA_APP_COPY.botsFailed}
          onRetry={() => void read.refetch()}
        />
      ) : null}
      {read.isSuccess && bots.length === 0 && !offersNew ? (
        <p className="text-ui-sm text-muted-foreground">
          {JIRA_APP_COPY.noBots}
        </p>
      ) : null}
      {offersRow ? (
        <ul className="max-h-[50dvh] min-w-0 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/60">
          {bots.map((bot) => (
            <BotToAdd key={bot.botChatId} bot={bot} onPicked={props.onPicked} />
          ))}
          {offersNew ? (
            <OtherAnswer onClick={onNewBot}>
              <NewBotLine />
            </OtherAnswer>
          ) : null}
          <ToolsAlone onConnectTools={onConnectTools} />
        </ul>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={props.onClose}>
          {COPY.cancel}
        </Button>
      </DialogFooter>
    </>
  );
}

function ToolsAlone(props: {
  readonly onConnectTools: (() => void) | null;
}): ReactNode {
  if (props.onConnectTools === null) return null;
  return (
    <OtherAnswer onClick={props.onConnectTools}>
      <span className="flex size-5 shrink-0 items-center justify-center">
        <MessageSquare aria-hidden className="size-3.5" />
      </span>
      {JIRA_APP_COPY.toolsAlone}
    </OtherAnswer>
  );
}

/** An answer that is none of the bots. */
function OtherAnswer(props: {
  readonly onClick: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <li>
      <button
        type="button"
        className="flex min-h-11 w-full min-w-0 items-center gap-2.5 px-3 py-2.5 text-left text-ui-sm outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:bg-foreground/8"
        onClick={props.onClick}
      >
        {props.children}
      </button>
    </li>
  );
}

function BotToAdd(props: {
  readonly bot: JiraAppBot;
  readonly onPicked: (bot: JiraAppBot) => void;
}): ReactNode {
  const { bot } = props;
  const stands = jiraAppOnItsWay(bot.jiraApp);
  return (
    <li className="flex min-w-0 items-center gap-2.5 px-3 py-2.5">
      <BotLook bot={bot} />
      <div className="flex min-w-0 flex-1 flex-col text-ui-sm">
        <span className="truncate">{bot.title}</span>
        {stands === null ? null : (
          <span className="text-muted-foreground">{stands}</span>
        )}
      </div>
      <Button
        type="button"
        variant="outline"
        aria-label={
          stands === null
            ? JIRA_APP_COPY.adding(bot.title)
            : JIRA_APP_COPY.continuing(bot.title)
        }
        onClick={() => props.onPicked(bot)}
      >
        {stands === null ? JIRA_APP_COPY.add : JIRA_APP_COPY.continueAdding}
      </Button>
    </li>
  );
}

function addingStanding(
  jiraApp: BotJiraApp,
  starts: boolean,
  unknown: boolean,
) {
  if (unknown)
    return {
      tone: "plain" as const,
      line: "Reload the page to see where this bot is.",
    };
  if (starts && !jiraAppStands(jiraApp))
    return { tone: "busy" as const, line: JIRA_APP_COPY.creating };
  return jiraAppStanding(jiraApp, MAY_CHANGE, false);
}

function AddingBot(props: {
  readonly bot: JiraAppBot;
  readonly onClose: () => void;
}): ReactNode {
  const { bot, onClose } = props;
  const jiraApp = useJiraAppOf(bot);
  useJiraAppWatch(jiraApp);
  const starts = jiraAppOnItsWay(bot.jiraApp) === null;
  const state = jiraApp.query.data?.state;
  const stands = jiraAppStands(jiraApp);
  const unknown = jiraApp.writing === null && state === "unavailable";
  const over =
    !unknown && state !== undefined && (state === "connected" || !stands);
  const started = useRef(false);
  const stood = useRef(!starts);
  // Start Connect on mount for a fresh pick, and close once the flow ends.
  useEffect(() => {
    if (starts && !started.current) {
      started.current = true;
      jiraApp.connect();
      return;
    }
    if (stands || unknown) stood.current = true;
    if ((stood.current || state === "connected") && over) onClose();
  }, [starts, stands, unknown, state, over, jiraApp, onClose]);
  const { tone, line } = addingStanding(jiraApp, starts, unknown);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{JIRA_APP_COPY.adding(bot.title)}</DialogTitle>
      </DialogHeader>
      <div className="flex min-w-0 items-center gap-2.5">
        <BotLook bot={bot} />
        <ConnectorLine tone={tone}>
          <span role={tone === "failed" ? "alert" : "status"}>{line}</span>
        </ConnectorLine>
      </div>
      {unknown ? null : <JiraSites jiraApp={jiraApp} />}
      <DialogFooter>
        {unknown ? (
          <Button type="button" variant="ghost" onClick={onClose}>
            Close
          </Button>
        ) : (
          <AddingBotFooter bot={bot} jiraApp={jiraApp} onClose={onClose} />
        )}
      </DialogFooter>
    </>
  );
}

function AddingBotFooter(props: {
  readonly bot: JiraAppBot;
  readonly jiraApp: BotJiraApp;
  readonly onClose: () => void;
}): ReactNode {
  const { bot, jiraApp, onClose } = props;
  const phone = useBotEditorSheet();
  const actions = useJiraAppActions(jiraApp, MAY_CHANGE, () => undefined);
  const state = jiraApp.query.data?.state;
  const refused = jiraAppRefused(jiraApp);
  const next = jiraAppNext(jiraApp);
  const cancel = jiraAppCancel(jiraApp);
  return (
    <>
      {refused ? (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            jiraApp.dismiss();
            onClose();
          }}
        >
          Close
        </Button>
      ) : null}
      {state === "install" && !phone ? (
        <ServiceRowActions
          setButton={undefined}
          provider="jira"
          handle={bot.title}
          actions={actions}
        />
      ) : null}
      {state === "install" && phone
        ? actions.toReversed().map(({ label, destructive, ...action }) => (
            <Button
              key={label}
              type="button"
              variant={destructive ? "ghost" : "outline"}
              disabled={action.disabled}
              onClick={(event) => action.onSelect(event.currentTarget)}
            >
              {label}
            </Button>
          ))
        : null}
      {state === "install" || refused ? null : (
        <Button
          type="button"
          variant="ghost"
          disabled={cancel.disabled}
          onClick={cancel.onPress}
        >
          {COPY.cancel}
        </Button>
      )}
      {next === null ? null : (
        <Button type="button" disabled={next.disabled} onClick={next.onPress}>
          {next.label}
          {next.pending ? <MutedAgentSpinner /> : null}
        </Button>
      )}
    </>
  );
}

/** What Disconnect ends while bots are in Jira under their own names. */
export function DisconnectJiraDialog(props: {
  readonly usage: ConnectorUsageRead;
  readonly service: EnvironmentConnectorSummary;
  readonly environmentId: string;
  /** The connector as its row names it. */
  readonly name: string;
  /** Those the shared connection stops with it. Null where that can't be told. */
  readonly bots: readonly ConnectorUsageBot[] | null;
  readonly opener: HTMLElement | null;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const { service } = props;
  const personal = useConfigurationIsPersonal();
  const team = useConfigurationName();
  const { data: apps = [] } = useJiraAppBotsQuery(props.environmentId);
  const names = apps.flatMap(({ jiraApp }) =>
    jiraApp.state === "connected" ? [jiraApp.name] : [],
  );
  const cost = JIRA_APP_COPY.leaving(
    names,
    jiraBotsOf(service)?.count ?? 0,
    props.usage === "loading" ? undefined : props.usage?.jiraDisconnectTriggers,
  );
  const reach =
    connectorServiceConnection(service) === "not_connected"
      ? null
      : disconnectReach(
          { personal, name: team },
          props.name,
          service.catalogueId,
          props.bots?.length ?? null,
        );
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={props.onClose}
      title={JIRA_APP_COPY.disconnectAsked(personal ? null : team)}
      description={
        <JiraAppsLeft
          text={reach === null ? cost : `${cost} ${reach}`}
          pages={jiraAppsPages(apps)}
        />
      }
      cascadeSummary={null}
      actionLabel={COPY.disconnect}
      isPending={false}
      blockedReason={null}
      returnFocusTo={props.opener}
      onConfirm={props.onConfirm}
    >
      {props.bots?.length ? <StoppingBots bots={props.bots} /> : null}
    </ConfirmDestructiveDialog>
  );
}

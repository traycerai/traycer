import {
  Fragment,
  useMemo,
  useLayoutEffect,
  useCallback,
  useState,
  useRef,
  type ReactNode,
  type Ref,
} from "react";
import {
  Check,
  Copy,
  ChevronDown,
  ChevronRight,
  ChevronUp,
} from "lucide-react";
import { connectorProviderIdSchema } from "@traycer/protocol/environment/connector-bindings";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type { ChannelService } from "@/components/task-bots/bot-channels/channel-row";
import { PauseFailure } from "@/components/task-bots/bot-channels/service-row";
import {
  useBotSetPlacesQuery,
  useBotServicePause,
  type ServicePause,
} from "@/hooks/bot-connectors/use-bot-places";
import { ChatBotMenu } from "./chat-bot-menu";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import type { TriggersOpening } from "@/components/task-bots/bot-settings-dialog-store";
import { useTaskTitles } from "@/components/settings/panels/use-worktree-task-titles";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { JIRA_APP_COPY } from "@traycer/protocol/environment/connector-jira-app";
import { useJiraAppBotsQuery } from "@/hooks/bot-connectors/use-jira-app-bots-query";
import { TeamReadFailed } from "./team-read-failed";
import { GITHUB_BOT_COPY } from "@traycer/protocol/environment/connector-github-bot";
import {
  githubGroups,
  githubLines,
  githubNameOnly,
  GITHUB_USAGE_COPY,
} from "@traycer/protocol/environment/connector-github-usage";
import { Input } from "@/components/ui/input";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { Button } from "@/components/ui/button";
import { useEnvironmentMembers } from "@/hooks/environment/use-environment-members-query";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { useHostClient } from "@/lib/host";
import { cn } from "@/lib/utils";
import { displayPersonName } from "@/lib/identity/person-name";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { FirstBotPicker } from "./use-first-bot-picker";
import { AddToBotButton } from "./add-to-bot-button";
import { BotServiceRemoval } from "./bot-service-removal";
import { BotTriggerActivity } from "./bot-trigger-activity";
import { isAddedTo, type AddingBots } from "./connector-added-bot";
import {
  addToBotTitle,
  botCount,
  type ConnectorBots,
  type ConnectorUse,
} from "./connector-list-model";
import { GitlabUsingBotLine, GitlabUsingBotMenu } from "./gitlab-using-bot";
import {
  AddedBotActions,
  BotStanding,
  PagerDutyStanding,
  PagerDutyWeek,
  ResumeBotButton,
} from "./pagerduty-bot";
import { UsageBotMascot } from "./usage-bot-mascot";
import { usePausedBot } from "./use-paused-bot";
import { useUsageBotLinks } from "./use-usage-bot-links";

/** Opens the bots under the row, including a known empty list. */
export function ConnectorBotsButton(props: {
  readonly usedBy: ConnectorBots;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  const { usedBy } = props;
  if (usedBy === null) return null;
  if (usedBy === "unread")
    return (
      <span className="text-ui-sm text-muted-foreground">
        Bot count unavailable
      </span>
    );
  // Every bot of a team answers on GitHub when named. Those behind the fold
  // aren't set up for it, so they don't count here.
  const { configured, named, fold } = githubGroups(usedBy.bots, "");
  const count =
    configured.length + (fold === null ? named.length : 0) + usedBy.more;
  const unsure = usedBy.configuredOnly && count > 0;
  return (
    <BotCountButton
      count={unsure || (fold !== null && count === 0) ? null : count}
      expanded={props.expanded}
      onToggle={props.onToggle}
    />
  );
}

/** How many bots use a connector, over the list of them. */
export function BotCountButton(props: {
  readonly count: number | null;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  const { count, expanded } = props;
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <Button
      type="button"
      variant="ghost"
      size="row-count"
      data-connector-count=""
      aria-expanded={expanded}
      onClick={props.onToggle}
    >
      {count === null ? "Bots" : COPY.bots(count)}
      <Chevron aria-hidden />
    </Button>
  );
}

/** Offers a trigger-based service to another bot. */
export function AddConnectorBotButton(props: {
  readonly picker?: FirstBotPicker;
  readonly usedBy:
    | Pick<ConnectorUse, "environmentId" | "installKey" | "place" | "bots">
    | "unread"
    | null;
  readonly catalogueId: string | null;
  /** Whether this person may give the connector to a bot from here. */
  readonly canEdit: boolean;
  /** Null in a row that can't show what a pick added. */
  readonly adding: AddingBots | null;
  /** While the row is being written. */
  readonly held: boolean;
}): ReactNode {
  const { usedBy, catalogueId } = props;
  const title = props.canEdit ? addToBotTitle(catalogueId) : null;
  return title === null || usedBy === null || usedBy === "unread" ? null : (
    <AddToBotButton
      title={title}
      environmentId={usedBy.environmentId}
      place={usedBy.place ?? null}
      catalogueId={catalogueId}
      triggersOn={newTriggerOpening(catalogueId, usedBy.installKey)}
      using={usedBy.bots}
      adding={props.adding}
      picker={props.picker}
      held={props.held}
    />
  );
}

/** The bots a Disconnect stops, by name, under its question's first line. */
export function StoppingBots(props: {
  readonly bots: readonly ConnectorUsageBot[];
}): ReactNode {
  return (
    <ul className="flex min-w-0 flex-col gap-2 px-5 pb-5 text-ui-sm">
      {props.bots.map((bot) => (
        <li
          key={usageBotKey(bot)}
          className="flex min-w-0 items-center gap-2.5"
        >
          <UsageBotMascot bot={bot} />
          <span className="min-w-0 wrap-anywhere">{bot.title}</span>
        </li>
      ))}
    </ul>
  );
}

interface BotListProps {
  readonly usedBy: ConnectorUse;
  readonly catalogueId: string | null;
  /** Whether this person may give the connector to a bot from here. */
  readonly canEdit: boolean;
  /** Null in a row that can't show what a pick added. */
  readonly adding: AddingBots | null;
}

/**
 * What the button of bots opens under a row. This is the one place where a
 * connector has content of its own.
 */
export function ConnectorBotList(props: BotListProps): ReactNode {
  const { bots, more } = props.usedBy;
  if (props.catalogueId === "atlassian" && bots.length === 0 && more > 0)
    return <JiraBotNames environmentId={props.usedBy.environmentId} />;
  if (bots.length === 0 && more === 0)
    return (
      <div className="border-t py-2 text-ui-sm text-muted-foreground">
        No bots yet
      </div>
    );
  return (
    <>
      {bots.length === 0 ? null : <NamedBots {...props} />}
      {more === 0 ? null : (
        <div className="border-t py-2 text-ui-xs text-muted-foreground">
          {botCount(more, bots.length > 0)}
        </div>
      )}
    </>
  );
}

/** Opening the count retries the failed query. The row takes over on success. */
function JiraBotNames(props: { readonly environmentId: string }): ReactNode {
  const read = useJiraAppBotsQuery(props.environmentId);
  return read.isError ? (
    <TeamReadFailed
      message={JIRA_APP_COPY.botsFailed}
      onRetry={() => void read.refetch()}
    />
  ) : (
    <MutedAgentSpinner />
  );
}

function NamedBots(props: BotListProps): ReactNode {
  return props.catalogueId === "slack" ? (
    <BotsByTask usedBy={props.usedBy} />
  ) : (
    <BotsByTrigger {...props} />
  );
}

/** Each bot with its task's name, and the way to its chat there. */
function BotsByTask({ usedBy }: { readonly usedBy: ConnectorUse }): ReactNode {
  const { bots } = usedBy;
  const { openChat } = useUsageBotLinks();
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const tasks = useTaskTitles(
    useTaskRecordRequester(useHostClient()),
    useMemo(() => bots.map(({ taskId }) => taskId), [bots]),
    cloudAuthorized,
  );
  return (
    <ul className="min-w-0 divide-y border-t text-ui-sm">
      {bots.map((bot) => (
        <ChatBotRow
          key={usageBotKey(bot)}
          bot={bot}
          usedBy={usedBy}
          provider="slack"
          taskTitle={tasks.get(bot.taskId)}
          lines={null}
          activity={null}
          legacy={null}
        >
          <button
            type="button"
            className="flex min-h-11 w-full min-w-0 items-center gap-2 py-2 text-left outline-none max-sm:@max-[8rem]:gap-1 hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring active:bg-foreground/8"
            onClick={() => openChat(bot.taskId, bot.botChatId)}
          >
            <UsageBotMascot bot={bot} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="min-w-0 wrap-anywhere max-sm:line-clamp-2 sm:truncate">
                {bot.title}
              </span>
              <span className="truncate text-ui-xs text-muted-foreground empty:hidden">
                {tasks.get(bot.taskId)}
              </span>
            </span>
            <ChevronRight
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
          </button>
        </ChatBotRow>
      ))}
    </ul>
  );
}

/** What each bot listens to, and the way to change it. */
function BotsByTrigger(props: BotListProps): ReactNode {
  const { usedBy, catalogueId } = props;
  const nameOf = useEnvironmentMembers(
    usedBy.environmentId,
    usedBy.connectedBy !== null,
  );
  // Nobody is named for a person who has left since.
  const connectedBy =
    usedBy.connectedBy === null
      ? null
      : displayPersonName(nameOf(usedBy.connectedBy)?.displayName ?? null);
  return (
    <div className="flex min-w-0 flex-col divide-y border-t text-ui-sm">
      <ul className="min-w-0 divide-y">
        {catalogueId === "github" ? (
          <GithubBots {...props} />
        ) : (
          usedBy.bots.map((bot) => (
            <UsingBot
              key={usageBotKey(bot)}
              bot={bot}
              catalogueId={catalogueId}
              usedBy={usedBy}
              canEdit={props.canEdit}
              adding={props.adding}
            />
          ))
        )}
      </ul>
      {connectedBy === null ? null : (
        <span className="min-w-0 py-2 wrap-anywhere text-muted-foreground">
          Connected by {connectedBy}
        </span>
      )}
    </div>
  );
}

const GITHUB_BOTS_PAGE = 50;

function GithubBots(props: BotListProps): ReactNode {
  const [limit, setLimit] = useState(GITHUB_BOTS_PAGE);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const { configured, fold, named } = githubGroups(props.usedBy.bots, search);
  const row = (bot: ConnectorUsageBot) =>
    bot.github ? (
      <GithubBot
        key={usageBotKey(bot)}
        bot={bot}
        github={bot.github}
        usedBy={props.usedBy}
      />
    ) : (
      <UsingBot key={usageBotKey(bot)} {...props} bot={bot} />
    );
  return (
    <>
      {configured.map(row)}
      {fold === null ? null : (
        <li className="flex flex-col items-start gap-2 py-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
              setSearch("");
              setLimit(GITHUB_BOTS_PAGE);
            }}
          >
            {fold}
            {open ? <ChevronUp /> : <ChevronDown />}
          </Button>
          {open ? (
            <Input
              type="search"
              aria-label={GITHUB_USAGE_COPY.search}
              placeholder={GITHUB_USAGE_COPY.search}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setLimit(GITHUB_BOTS_PAGE);
              }}
            />
          ) : null}
        </li>
      )}
      {fold === null || open ? named.slice(0, limit).map(row) : null}
      {open && named.length > limit ? (
        <li className="py-2">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={(event) => {
              const last =
                event.currentTarget.closest("li")?.previousElementSibling;
              setLimit((n) => n + GITHUB_BOTS_PAGE);
              requestAnimationFrame(() =>
                last?.nextElementSibling?.querySelector("button")?.focus(),
              );
            }}
          >
            Show more
          </Button>
        </li>
      ) : null}
      {fold !== null && open && named.length === 0 ? (
        <li role="status" className="py-2 text-ui-sm text-muted-foreground">
          {COPY.noMatches}
        </li>
      ) : null}
    </>
  );
}

function GithubBot({
  bot,
  github,
  usedBy,
}: {
  readonly bot: ConnectorUsageBot;
  readonly github: NonNullable<ConnectorUsageBot["github"]>;
  readonly usedBy: ConnectorUse;
}): ReactNode {
  const { addresses, triggers } = githubLines(
    github,
    usedBy.installKey === null,
  );
  return (
    <ChatBotRow
      bot={bot}
      provider="github"
      usedBy={usedBy}
      legacy={null}
      renderLines={(editable) => (
        <>
          {addresses.map(({ address, line }) => (
            <span
              key={address ?? line}
              className="flex min-w-0 items-center gap-1"
            >
              <TriggerLine>{line}</TriggerLine>
              {address && editable ? (
                <CopyGithubAddress address={address} />
              ) : null}
            </span>
          ))}
          {triggers?.map(({ bindingId, line }) => (
            <TriggerLine key={bindingId}>{line}</TriggerLine>
          ))}
        </>
      )}
      activity={
        githubNameOnly(bot) ? null : (
          <BotTriggerActivity
            bot={bot}
            catalogueId="github"
            installKey={usedBy.installKey}
          />
        )
      }
    />
  );
}

function CopyGithubAddress({
  address,
}: {
  readonly address: string;
}): ReactNode {
  const { copied, copy } = useClipboardCopy({
    resetMs: 1500,
    onSuccess: null,
    onError: null,
  });
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={GITHUB_BOT_COPY.copyAddress(address)}
      onClick={() => copy(address)}
    >
      {copied ? <Check /> : <Copy />}
    </Button>
  );
}

interface UsingBotProps {
  readonly bot: ConnectorUsageBot;
  readonly catalogueId: string | null;
  readonly usedBy: ConnectorUse;
  readonly canEdit: boolean;
  readonly adding: AddingBots | null;
}

function UsingBot(props: UsingBotProps): ReactNode {
  const { catalogueId, bot, usedBy } = props;
  if (catalogueId === "pagerduty") return <PagerDutyUsingBot {...props} />;
  const provider = chatProvider(catalogueId);
  const lines = (
    <>
      {catalogueId === "gitlab" ? <GitlabUsingBotLine bot={bot} /> : null}
      {bot.triggers?.map(({ bindingId, line }) => (
        <TriggerLine key={bindingId}>{line}</TriggerLine>
      ))}
    </>
  );
  const activity = (
    <BotTriggerActivity
      bot={bot}
      catalogueId={catalogueId}
      installKey={usedBy.installKey}
    />
  );
  const removal =
    catalogueId === "telegram" || catalogueId === "webhook" ? (
      <BotServiceRemoval bot={bot} service={catalogueId} />
    ) : null;
  if (provider !== null)
    return (
      <ChatBotRow
        bot={bot}
        usedBy={usedBy}
        provider={provider}
        lines={lines}
        activity={activity}
        legacy={
          catalogueId === "gitlab" ? <GitlabUsingBotMenu bot={bot} /> : removal
        }
      />
    );
  return (
    <BotRow
      bot={bot}
      lines={lines}
      activity={activity}
      multipleTextButtons={removal !== null}
    >
      <EditBotButton
        bot={bot}
        onChannels={usedBy.inChannels?.has(usageBotKey(bot)) === true}
        label="Edit"
      />
      {removal}
    </BotRow>
  );
}

/** Don't read places for bots below the fold until they come into view. */
function useBotInView() {
  const [visible, setVisible] = useState(
    typeof IntersectionObserverEntry === "undefined",
  );
  const observe = useCallback(
    (row: HTMLLIElement | null) => {
      if (row === null || visible) return;
      const observer = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        setVisible(true);
      });
      observer.observe(row);
      return () => observer.disconnect();
    },
    [visible],
  );
  return { visible, observe };
}

interface ChatBotProps {
  readonly bot: ConnectorUsageBot;
  readonly provider: ChannelService;
  readonly usedBy: ConnectorUse;
  readonly lines?: ReactNode;
  readonly renderLines?: (editable: boolean) => ReactNode;
  readonly taskTitle?: string | undefined;
  readonly activity: ReactNode;
  readonly legacy: ReactNode;
  /** Slack opens the task from the name. */
  readonly children?: ReactNode;
}

function ChatBotRow(props: ChatBotProps): ReactNode {
  const { bot, provider, usedBy, children } = props;
  const { taskId, botOwnerKey, botChatId } = bot;
  const { visible, observe } = useBotInView();
  const key = { taskId, botOwnerKey, botChatId };
  const places = useBotSetPlacesQuery(
    key,
    provider,
    provider === "discord" ? usedBy.installKey : null,
    visible,
  );
  const pause = useBotServicePause(
    key,
    provider,
    places.isError ? null : places.data,
    bot.canEdit === false,
  );
  const editable = pause === null || pause.toggle !== null;
  const paused = pause?.paused === true;
  if (children && !pause) return <li ref={observe}>{children}</li>;
  return (
    <BotRow
      rowRef={observe}
      bot={bot}
      name={editable ? children : null}
      paused={paused}
      lines={
        <>
          {!editable && props.taskTitle ? (
            <TriggerLine>{props.taskTitle}</TriggerLine>
          ) : null}
          <PauseFailure pause={pause} />
          {props.renderLines?.(editable) ?? props.lines}
        </>
      }
      activity={paused ? null : props.activity}
      multipleTextButtons={
        paused || (provider === "telegram" && pause === null)
      }
    >
      {editable ? <ChatBotActions {...props} pause={pause} /> : null}
    </BotRow>
  );
}

const BOT_ACTION_LAYOUT =
  "flex items-center gap-2 @max-[7rem]:gap-1 sm:contents";

function ChatBotActions(
  props: ChatBotProps & { readonly pause: ServicePause | null },
): ReactNode {
  const { bot, pause } = props;
  const edit = useRef<HTMLButtonElement>(null);
  const pressed = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (pause === null || pause.pending) return;
    const button = pressed.current;
    pressed.current = null;
    if (
      button !== null &&
      !pause.paused &&
      (document.activeElement === button ||
        document.activeElement === document.body)
    )
      edit.current?.focus();
  }, [pause]);
  return (
    <>
      {pause?.paused ? (
        <ResumeBotButton
          title={bot.title}
          resuming={pause.pending}
          onPress={(button) => {
            if (pause.pending) return;
            pressed.current = button;
            pause.toggle?.();
          }}
        />
      ) : null}
      <div
        className={
          pause?.paused ? cn(BOT_ACTION_LAYOUT, "shrink-0") : "contents"
        }
      >
        <EditBotButton buttonRef={edit} bot={bot} onChannels label="Edit" />
        <ChatActionsMenu {...props} />
      </div>
    </>
  );
}

function ChatActionsMenu(
  props: ChatBotProps & { readonly pause: ServicePause | null },
): ReactNode {
  const { bot, provider, pause } = props;
  if (pause === null) return props.legacy;
  if (provider === "gitlab")
    return <GitlabUsingBotMenu bot={bot} pause={pause} />;
  return (
    <ChatBotMenu
      bot={bot}
      provider={provider}
      installKey={provider === "discord" ? props.usedBy.installKey : null}
      pause={pause}
    />
  );
}

function PagerDutyUsingBot(props: UsingBotProps): ReactNode {
  const { bot, usedBy, adding } = props;
  const { installKey } = usedBy;
  const pausing = usePausedBot(bot);
  const { paused, resuming, resume } = pausing;
  const editButton = useRef<HTMLButtonElement>(null);
  // Without the right to change the bot there is no Edit either.
  const mayResume = paused && usedBy.connected && bot.canEdit !== false;
  const onResume = async (button: HTMLButtonElement): Promise<void> => {
    const goesOn = await resume();
    const { activeElement } = document;
    // The pressed button is about to go, or went with a read that came first.
    if (goesOn && (activeElement === button || activeElement === document.body))
      editButton.current?.focus();
  };
  const added =
    !paused &&
    adding !== null &&
    installKey !== null &&
    isAddedTo(bot, adding.added)
      ? { trigger: adding.added, installKey, done: () => adding.setAdded(null) }
      : null;
  return (
    <BotRow
      bot={bot}
      multipleTextButtons={mayResume}
      lines={bot.triggers?.map(({ bindingId, line, answers }) => (
        <Fragment key={bindingId}>
          <TriggerLine>{line}</TriggerLine>
          {added?.trigger.bindingId === bindingId ? (
            <TriggerLine>
              <PagerDutyWeek
                bot={bot}
                installKey={added.installKey}
                serviceId={added.trigger.serviceId}
              />
            </TriggerLine>
          ) : null}
          {/* An older server doesn't say where the answers go. */}
          {paused || added !== null || answers === undefined ? null : (
            <TriggerLine>Answers: {answers ?? "in its chat"}</TriggerLine>
          )}
        </Fragment>
      ))}
      activity={
        added === null ? (
          <BotStanding>
            <PagerDutyStanding
              pausing={pausing}
              mayResume={mayResume}
              bot={bot}
              environmentId={usedBy.environmentId}
              installKey={installKey}
              canEdit={props.canEdit}
            />
          </BotStanding>
        ) : (
          <AddedBotActions
            bot={bot}
            added={added.trigger}
            onDone={added.done}
          />
        )
      }
    >
      {added === null ? (
        <>
          {mayResume ? (
            <ResumeBotButton
              title={bot.title}
              resuming={resuming}
              onPress={(button) => void onResume(button)}
            />
          ) : null}
          <EditBotButton
            buttonRef={editButton}
            bot={bot}
            onChannels={false}
            label="Edit bot"
          />
        </>
      ) : null}
    </BotRow>
  );
}

/** A bot, what it listens to, and on its right how that goes. */
function BotRow(props: {
  readonly rowRef?: Ref<HTMLLIElement>;
  readonly paused?: boolean;
  readonly name?: ReactNode;
  readonly bot: ConnectorUsageBot;
  readonly lines: ReactNode;
  readonly activity: ReactNode;
  readonly multipleTextButtons?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const {
    bot,
    rowRef,
    name,
    paused,
    lines,
    activity,
    multipleTextButtons,
    children,
  } = props;
  return (
    <li
      ref={rowRef}
      className="@container grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 py-2 max-sm:[reading-flow:grid-rows] sm:flex"
    >
      {name ? null : <UsageBotMascot bot={bot} />}
      <span className="flex min-w-0 flex-1 flex-col max-sm:contents">
        <span
          className={cn(
            "flex min-w-0 flex-col",
            name
              ? "col-span-2 @max-[14rem]:col-span-full"
              : "@max-[14rem]:col-[2/-1]",
          )}
        >
          {name ?? (
            <span className="min-w-0 wrap-anywhere max-sm:line-clamp-2 sm:truncate">
              {bot.title}
            </span>
          )}
          {paused ? <TriggerLine>Paused</TriggerLine> : null}
        </span>
        <span className="flex min-w-0 flex-col empty:hidden max-sm:order-1 max-sm:col-[2/-1] sm:contents">
          {lines}
        </span>
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden has-[>:only-child:empty]:hidden max-sm:order-2 max-sm:col-[2/-1] max-sm:@max-[8rem]:col-span-full sm:contents">
        {activity}
      </div>
      <div
        className={cn(
          BOT_ACTION_LAYOUT,
          "flex-wrap empty:hidden",
          multipleTextButtons
            ? "@max-[18rem]:order-3 @max-[18rem]:col-span-full @max-[18rem]:justify-end"
            : "@max-[14rem]:order-3 @max-[14rem]:col-span-full @max-[14rem]:justify-end",
        )}
      >
        {children}
      </div>
    </li>
  );
}

function TriggerLine(props: { readonly children: ReactNode }): ReactNode {
  return (
    <span className="text-ui-xs wrap-anywhere text-muted-foreground empty:hidden">
      {props.children}
    </span>
  );
}

function EditBotButton(props: {
  readonly buttonRef?: Ref<HTMLButtonElement>;
  readonly bot: ConnectorUsageBot;
  readonly onChannels: boolean;
  readonly label: string;
}): ReactNode {
  const { bot, onChannels, label, buttonRef } = props;
  const { editing, opened, edit } = useUsageBotLinks();
  // An older server doesn't say who may change it; the editor does then.
  return bot.canEdit === false ? null : (
    <Button
      ref={buttonRef}
      type="button"
      size="sm"
      variant="outline"
      aria-label={`Edit ${bot.title}`}
      // Not `disabled`, which would drop the focus until the bot is drawn.
      aria-disabled={editing || undefined}
      className="aria-disabled:opacity-50"
      onClick={(event) =>
        edit(
          bot,
          onChannels ? "channels" : "triggers",
          event.currentTarget,
          null,
        )
      }
    >
      {label}
      {opened?.taskId === bot.taskId && opened.botChatId === bot.botChatId ? (
        <MutedAgentSpinner />
      ) : null}
    </Button>
  );
}

/** The new-trigger form a connector's "Add to a bot" opens on, if known. */
function newTriggerOpening(
  catalogueId: string | null,
  installKey: string | null,
): TriggersOpening | null {
  if (catalogueId === "github") {
    return { kind: "new", provider: "github", installKey };
  }
  if (installKey === null) return null;
  const provider = connectorProviderIdSchema.safeParse(
    connectorCatalogueProvider(catalogueId ?? ""),
  );
  return provider.success
    ? { kind: "new", provider: provider.data, installKey }
    : null;
}

/** Whether a bot meets a connector on its Channels tab, not on Triggers. */
function chatProvider(catalogueId: string | null): ChannelService | null {
  const provider = connectorCatalogueProvider(catalogueId ?? "");
  switch (provider) {
    case "slack":
    case "discord":
    case "telegram":
    case "teams":
    case "github":
    case "gitlab":
    case "linear":
    case "jira":
      return provider;
    default:
      return null;
  }
}

import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorMentionChoice } from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import { JIRA_APP_COPY } from "@traycer/protocol/environment/connector-jira-app";
import {
  ListeningRow,
  Receiver,
} from "@/components/task-bots/bot-channels/listening/listening-row";
import {
  rowName,
  rowTitle,
  type ListeningWords,
} from "@/components/task-bots/bot-channels/listening/listening-names";
import { BotKnownPeople } from "@/components/task-bots/bot-people/bot-known-people";
import { BotServiceAudience } from "@/components/task-bots/bot-people/bot-service-audience";
import { chatRow } from "@/components/task-bots/chat-rows";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useJiraAppInstallKey } from "@/hooks/bot-connectors/use-bot-jira-app";
import { useBotSetPlacesQuery } from "@/hooks/bot-connectors/use-bot-places";
import {
  useJiraAppTriggerBindings,
  type JiraTriggerBinding,
  type JiraTriggerBindings,
} from "@/hooks/bot-connectors/use-jira-app-triggers";
import {
  useJiraTriggerPause,
  useJiraWhereSave,
} from "@/hooks/bot-connectors/use-jira-listening";
import {
  useBotTriggerScopeOptions,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useRefetchOnWindowFocus } from "@/hooks/use-refetch-on-window-focus";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import { useMentionReads } from "./use-bot-mentions";

const WORDS: ListeningWords = {
  // Without a name, what stands in for one starts the line, so it takes a capital.
  title: (row) => (row.name === "" ? rowTitle(row) : rowName(row)),
  thread: "Its own thread",
  // An issue's key already says which project it is in.
  beside: () => null,
};

const EVENT_TITLES: ReadonlyMap<string, string> = new Map([
  ["issue.created", "new issues"],
  ["issue.assigned", "assigned issues"],
  ["issue.transitioned", "status changes"],
]);

/** "New issues in Support". */
function triggerTitle({ triggers }: JiraTriggerBinding): string {
  const events = triggers
    .flatMap(({ kind }) => EVENT_TITLES.get(kind) ?? [])
    .join(" and ");
  const place = triggers.at(0)?.place ?? null;
  const title = place === null ? events : `${events} in ${place}`;
  return `${title.charAt(0).toUpperCase()}${title.slice(1)}`;
}

const LINE = "flex min-w-0 items-center gap-2.5 px-3.5 py-3";

/** A read that failed, in the panel's own line. */
function Unread(props: {
  readonly text: string;
  readonly fetching: boolean;
  readonly retry: () => void;
}): ReactNode {
  return (
    <>
      <span role="alert" className="text-ui-xs text-destructive">
        {props.text}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={props.fetching}
        onClick={props.retry}
      >
        Retry
      </Button>
    </>
  );
}

/** The bot, as who gets whatever has nowhere else to go. */
function BotReceiver(props: {
  readonly bot: ConnectorBotKey;
  readonly after: string;
}): ReactNode {
  const { bot } = props;
  const title = useMaybeEpicStore(
    (state) => chatRow(state.chats.byId, bot.botChatId)?.title ?? "",
    "",
  );
  return (
    <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
      <TaskChatMark
        chat={{ chatId: bot.botChatId, ownerUserId: null, hostId: null }}
        className="size-3.5"
        fallback={null}
        mascotSize={14}
      />
      <span className="truncate">
        {`${displayTitle(title, "bot")}${props.after}`}
      </span>
    </div>
  );
}

function TriggerLine(props: {
  readonly bot: ConnectorBotKey;
  readonly binding: JiraTriggerBinding;
  readonly pausable: boolean;
  readonly locked: boolean;
}): ReactNode {
  const { bot, binding } = props;
  const save = useJiraTriggerPause(bot, binding);
  const paused = save.isPending ? save.variables : binding.paused;
  const title = triggerTitle(binding);
  return (
    <li className={cn(LINE, "flex-wrap")}>
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui-sm text-foreground">{title}</div>
        <Receiver
          bot={bot}
          receiverChatId={binding.receiverChatId}
          thread={false}
          threadWord={WORDS.thread}
          beside={null}
        />
      </div>
      {props.pausable && !props.locked ? (
        <Select
          value={paused ? "off" : "on"}
          disabled={save.isPending}
          onValueChange={(value) => save.mutate(value === "off")}
        >
          <SelectTrigger size="sm" aria-label={title}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="on">On</SelectItem>
            <SelectItem value="off">Off</SelectItem>
          </SelectContent>
        </Select>
      ) : (
        <span className="text-ui-xs text-muted-foreground">
          {paused ? "Off" : "On"}
        </span>
      )}
      {save.isError ? (
        <p role="alert" className="basis-full text-ui-xs text-destructive">
          Couldn’t save. Try again.
        </p>
      ) : null}
    </li>
  );
}

/** The issues with somewhere of their own to go, from the places list. */
function issueRows(
  rows: readonly ConnectorPlaceRow[],
): readonly ConnectorPlaceRow[] {
  return rows.filter(
    ({ thread, receiverChatId }) => thread !== null || receiverChatId !== null,
  );
}

type HearsRead = Pick<
  JiraTriggerBindings,
  "answered" | "failed" | "fetching" | "retry"
>;

/**
 * The line under what it hears. It says where everything else goes only once
 * both reads have answered: before that nothing says the list above is all.
 */
function HearsEnd(props: {
  readonly bot: ConnectorBotKey;
  /** Whether anything is listed above it. */
  readonly others: boolean;
  readonly places: HearsRead;
  readonly triggers: HearsRead;
}): ReactNode {
  const reads = [props.places, props.triggers];
  const failed = reads.filter((read) => read.failed);
  if (failed.length > 0)
    return (
      <li className={cn(LINE, "flex-wrap")}>
        <Unread
          text="Couldn’t load what it hears."
          fetching={failed.some((read) => read.fetching)}
          retry={() => failed.forEach((read) => read.retry())}
        />
      </li>
    );
  if (!reads.every((read) => read.answered))
    return reads.some((read) => read.fetching) ? (
      <li className={LINE}>
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      </li>
    ) : null;
  return (
    <li className="px-3.5 py-3">
      <div className="text-ui-sm text-foreground">
        {props.others ? "Everywhere else" : "Issues where it’s called"}
      </div>
      <BotReceiver
        bot={props.bot}
        after={props.others ? " · Issues where it’s called" : ""}
      />
    </li>
  );
}

function Hears(props: {
  readonly bot: ConnectorBotKey;
  readonly installKey: string | null;
  readonly locked: boolean;
}): ReactNode {
  const { bot } = props;
  const read = useBotSetPlacesQuery(bot, "jira", true);
  useRefetchOnWindowFocus(read.refetch);
  const triggers = useJiraAppTriggerBindings(bot, props.installKey);
  const { bindings } = triggers;
  const issues = issueRows(
    read.data ? [...read.data.places, ...read.data.threads] : [],
  );
  return (
    <ul
      aria-label="What it hears"
      className="flex min-w-0 flex-col divide-y divide-border/60 [&>li]:px-3.5"
    >
      {bindings.map((binding) => (
        <TriggerLine
          key={binding.bindingId}
          bot={bot}
          binding={binding}
          pausable={triggers.supportsPause}
          locked={props.locked}
        />
      ))}
      {issues.map((row) => (
        <ListeningRow
          key={JSON.stringify([row.place, row.thread])}
          bot={bot}
          row={row}
          dense={false}
          words={WORDS}
        >
          {null}
        </ListeningRow>
      ))}
      <HearsEnd
        bot={bot}
        others={bindings.length > 0 || issues.length > 0}
        places={{
          answered: read.data !== undefined,
          failed:
            read.data === undefined &&
            read.isError &&
            isBotConnectorOutage(read.error),
          fetching: read.isFetching,
          retry: () => void read.refetch(),
        }}
        triggers={triggers}
      />
    </ul>
  );
}

/** What the project list has to say under its choices. */
function ProjectsStatus(props: {
  readonly places: BotTriggerScopeOptions;
}): ReactNode {
  const { places } = props;
  // Asking for more, or again, keeps the menu open.
  const stay = (run: () => void) => (event: Event) => {
    event.preventDefault();
    run();
  };
  if (places.status === "loading")
    return (
      <AgentSpinningDots
        className="m-2"
        testId={undefined}
        variant={undefined}
        tone="muted"
      />
    );
  return (
    <>
      {places.status === "ready" ? null : (
        <p role="alert" className="px-2 py-1.5 text-ui-xs text-destructive">
          Couldn’t load projects.
        </p>
      )}
      {places.retry === null ? null : (
        <DropdownMenuItem onSelect={stay(places.retry)}>Retry</DropdownMenuItem>
      )}
      {places.hasMore ? (
        <DropdownMenuItem
          disabled={places.loadingMore}
          onSelect={stay(() => void places.loadMore())}
        >
          Show more
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

const ALL_PROJECTS = `${JIRA_APP_COPY.allProjects.charAt(0).toUpperCase()}${JIRA_APP_COPY.allProjects.slice(1)}`;

/** The line for a choice that couldn't be read; null where nothing failed. */
function whereUnread(reads: {
  readonly failed: boolean;
  /** Refused as not there, which is no failure: there is nothing to choose. */
  readonly notFound: boolean;
  readonly pending: boolean;
  readonly retry: () => void;
}): ReactNode {
  if (!reads.failed || reads.notFound) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Unread
        text="Couldn’t load where it answers."
        fetching={reads.pending}
        retry={reads.retry}
      />
    </div>
  );
}

/** The projects somebody ticked; none for every project. */
function storedScopes(
  choice: Pick<ConnectorMentionChoice, "state" | "scopes">,
) {
  return choice.state === "narrowed" ? choice.scopes : [];
}

/** "Where": every project, or the ticked ones. Saved as it is picked. */
function Where(props: {
  readonly bot: ConnectorBotKey;
  readonly installKey: string;
  readonly locked: boolean;
}): ReactNode {
  const { bot, installKey } = props;
  const reads = useMentionReads(bot);
  const service = reads.lastKnown.find(({ provider }) => provider === "jira");
  const save = useJiraWhereSave(bot, installKey);
  const places = useBotTriggerScopeOptions({
    bot,
    provider: "jira",
    installKey,
    scopeKind: service?.where?.optionsKind ?? "project",
    enabled: service?.where !== undefined && service.where !== null,
  });
  const choice = service?.choice ?? null;
  const failure = whereUnread(reads);
  // A server that keeps no choice for this bot's app draws no control.
  if (choice === null)
    return failure === null ? null : (
      <div className="flex min-w-0 flex-col gap-1.5 px-3.5 py-3">
        <span className="text-ui-sm text-foreground">Where</span>
        {failure}
      </div>
    );
  const stored = storedScopes(choice);
  const picked = save.isPending
    ? save.variables.filter((key) => key !== "all")
    : stored.map(({ scopeKey }) => scopeKey);
  const everywhere = picked.length === 0 && choice.state !== "removed";
  const projects = places.options.filter(({ key }) => key !== "all");
  const nameOf = (key: string): string =>
    projects.find((project) => project.key === key)?.label ?? "A project";
  const none = everywhere ? ALL_PROJECTS : "None";
  const label = picked.length === 0 ? none : picked.map(nameOf).join(", ");
  function toggle(key: string): void {
    const next = picked.includes(key)
      ? picked.filter((item) => item !== key)
      : [...picked, key];
    // Nothing ticked is no choice: the bot goes back to every project.
    save.mutate(next.length === 0 ? ["all"] : next);
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-3.5 py-3">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="text-ui-sm text-foreground">Where</span>
        {props.locked ? (
          <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
            {label}
          </span>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`Where: ${label}`}
                aria-busy={save.isPending}
                disabled={save.isPending}
                className="min-w-0"
              >
                <span className="truncate">{label}</span>
                <ChevronDown aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-max max-w-72">
              <DropdownMenuCheckboxItem
                checked={everywhere}
                onCheckedChange={() => save.mutate(["all"])}
              >
                {ALL_PROJECTS}
              </DropdownMenuCheckboxItem>
              {projects.map((project) => (
                <DropdownMenuCheckboxItem
                  key={project.key}
                  checked={picked.includes(project.key)}
                  onCheckedChange={() => toggle(project.key)}
                >
                  {project.label}
                </DropdownMenuCheckboxItem>
              ))}
              <ProjectsStatus places={places} />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {save.isError ? (
        <p role="alert" className="text-ui-xs text-destructive">
          Couldn’t save. Try again.
        </p>
      ) : null}
      {failure}
    </div>
  );
}

/**
 * The body of the panel under a bot's Jira row, for a bot in Jira by its own
 * name: who can message it, what it hears, and in which projects.
 */
export function JiraListening(props: {
  readonly bot: ConnectorBotKey;
  readonly locked: boolean;
}): ReactNode {
  const { bot, locked } = props;
  const installKey = useJiraAppInstallKey(bot);
  return (
    <div className="-m-3 flex min-w-0 flex-col divide-y divide-border/60">
      <div className="flex min-w-0 flex-col px-3.5 py-3 has-[>div:empty]:hidden">
        <div className="flex min-w-0 flex-col gap-2 [&>section]:-mx-3.5 [&>section]:border-t-0">
          <BotServiceAudience bot={bot} provider="jira" />
          <BotKnownPeople bot={bot} provider="jira" />
        </div>
      </div>
      <Hears bot={bot} installKey={installKey} locked={locked} />
      {installKey === null ? null : (
        <Where bot={bot} installKey={installKey} locked={locked} />
      )}
    </div>
  );
}

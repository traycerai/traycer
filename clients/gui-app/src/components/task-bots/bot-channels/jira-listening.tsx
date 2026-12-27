import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ListedMentionChoice } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import { JIRA_APP_COPY } from "@traycer/protocol/environment/connector-jira-app";
import {
  ListeningRow,
  ReceiverLine,
} from "@/components/task-bots/bot-channels/listening/listening-row";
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
import { useListCollisionPadding } from "@/components/task-bots/bot-triggers/use-list-collision-padding";
import {
  useBotTriggerScopeOptions,
  useNextPages,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useRefetchOnWindowFocus } from "@/hooks/use-refetch-on-window-focus";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { useBotTriggerDescriptorsQuery } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import { usePlaceLevelLines } from "./listening/place-level-lines";
import { useMentionReads } from "./use-bot-mentions";

const EVENT_TITLES: ReadonlyMap<string, string> = new Map([
  ["issue.created", "new issues"],
  ["issue.assigned", "assigned issues"],
  ["issue.transitioned", "status changes"],
]);

/** "New issues in Support". */
function triggerTitle({ trigger }: JiraTriggerBinding): string {
  const { kinds, place } = trigger;
  const events = kinds
    .flatMap((kind) => EVENT_TITLES.get(kind) ?? [])
    .join(" and ");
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
  // Holds what is being saved, which is drawn until its save has settled.
  const slot = useWriteSlot<"on" | "off">();
  const [open, setOpen] = useState(false);
  const saving = slot.holder !== null;
  const shown = slot.holder ?? (binding.paused ? "off" : "on");
  const title = triggerTitle(binding);
  function pick(value: string): void {
    const picked = value === "off" ? "off" : "on";
    const release = slot.take(picked);
    if (release === null) return;
    void save
      .mutateAsync(picked === "off")
      .catch(() => undefined)
      .finally(release);
  }
  return (
    <li className={cn(LINE, "flex-wrap")}>
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui-sm text-foreground">{title}</div>
        <ReceiverLine
          bot={bot}
          receiverChatId={binding.receiverChatId}
          provider="jira"
          cut="never"
          beside={null}
        />
      </div>
      {props.pausable && !props.locked ? (
        <Select
          value={shown}
          open={open}
          onOpenChange={(next) => setOpen(next && !saving)}
          onValueChange={pick}
        >
          <SelectTrigger
            size="sm"
            aria-label={title}
            // Not `disabled`, which would drop the focus of whoever just picked.
            aria-disabled={saving}
            className="pointer-coarse:min-h-11"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="on">On</SelectItem>
            <SelectItem value="off">Off</SelectItem>
          </SelectContent>
        </Select>
      ) : (
        <span className="text-ui-xs text-muted-foreground">
          {shown === "off" ? "Off" : "On"}
        </span>
      )}
      {/* A save whose answer was lost may have landed: then nothing failed. */}
      {save.isError && !saving && save.variables !== binding.paused ? (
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
    ({ thread, receiverChatId, level }) =>
      level !== "off" && (thread !== null || receiverChatId !== null),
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
  const read = useBotSetPlacesQuery(bot, "jira", null, true);
  useRefetchOnWindowFocus(read.refetch);
  const triggers = useJiraAppTriggerBindings(bot, props.installKey);
  const descriptors = useBotTriggerDescriptorsQuery(bot, false);
  const { bindings } = triggers;
  const issues = issueRows(
    read.data ? [...read.data.places, ...read.data.threads] : [],
  );
  const shown = new Set(
    issues.filter((row) => row.thread === null).map((row) => row.place),
  );
  const { lines, failure, others } = usePlaceLevelLines(
    bot,
    "jira",
    props.locked || read.data?.canEdit === false,
    read.data === undefined ? null : shown,
  );
  return (
    <>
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
            locked={props.locked || serviceUnread(descriptors.data, "jira")}
          />
        ))}
        {issues.map((row) => (
          <ListeningRow
            key={JSON.stringify([row.place, row.thread])}
            bot={bot}
            row={row}
            dense={false}
            provider="jira"
          >
            {row.thread === null ? lines.get(row.place)?.select : null}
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
      {failure}
      <ul className="divide-y divide-border/60 empty:hidden">{others}</ul>
    </>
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
  /** Refused, which is no failure: there is nothing to choose. */
  readonly refusal: "forbidden" | "not_found" | null;
  readonly pending: boolean;
  readonly retry: () => void;
}): ReactNode {
  if (!reads.failed || reads.refusal !== null) return null;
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
function storedScopes(choice: Pick<ListedMentionChoice, "state" | "scopes">) {
  return choice.state === "narrowed" ? choice.scopes : [];
}

/** Whether what a save sent is what is stored. */
function isStored(
  sent: readonly string[],
  choice: Pick<ListedMentionChoice, "state" | "scopes">,
): boolean {
  if (sent.includes("all")) return choice.state === "everywhere";
  const stored = storedScopes(choice).map(({ scopeKey }) => scopeKey);
  return (
    stored.length === sent.length && sent.every((key) => stored.includes(key))
  );
}

/**
 * The list under "Where". It stays open while projects are ticked, and lists
 * first what was ticked as it opened.
 */
function WhereMenu(props: {
  readonly label: string;
  readonly picked: readonly string[];
  readonly everywhere: boolean;
  readonly saving: boolean;
  readonly places: BotTriggerScopeOptions;
  readonly projects: BotTriggerScopeOptions["options"];
  readonly onWrite: (scopeKeys: readonly string[]) => void;
}): ReactNode {
  const { label, picked, saving, places, projects } = props;
  const collisionPadding = useListCollisionPadding();
  // What was ticked as the list opened; null while it is closed.
  const [opened, setOpened] = useState<readonly string[] | null>(null);
  const atTop = new Set(opened ?? []);
  const listed = new Set(projects.map(({ key }) => key));
  // A ticked project that no page lists still has a row, to be unticked.
  const unlisted =
    places.status === "loading"
      ? []
      : [...new Set([...atTop, ...picked])]
          .filter((key) => !listed.has(key))
          .map((key) => ({ key, label: "A project" }));
  const rows = [...unlisted, ...projects].toSorted(
    (a, b) => Number(atTop.has(b.key)) - Number(atTop.has(a.key)),
  );
  function toggle(key: string): void {
    const next = picked.includes(key)
      ? picked.filter((item) => item !== key)
      : [...picked, key];
    // Nothing ticked is no choice: the bot goes back to every project.
    props.onWrite(next.length === 0 ? ["all"] : next);
  }
  return (
    <DropdownMenu
      open={opened !== null}
      onOpenChange={(open) => setOpened(open && !saving ? picked : null)}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={`Where: ${label}`}
          aria-busy={saving}
          aria-disabled={saving}
          className="min-w-0 pointer-coarse:min-h-11"
        >
          <span className="truncate">{label}</span>
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={collisionPadding}
        className="w-max max-w-72"
      >
        <DropdownMenuCheckboxItem
          checked={props.everywhere}
          disabled={saving}
          onCheckedChange={() => props.onWrite(["all"])}
        >
          {ALL_PROJECTS}
        </DropdownMenuCheckboxItem>
        {rows.map((project) => (
          <DropdownMenuCheckboxItem
            key={project.key}
            checked={picked.includes(project.key)}
            disabled={saving}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={() => toggle(project.key)}
          >
            {project.label}
          </DropdownMenuCheckboxItem>
        ))}
        <ProjectsStatus places={places} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** One save of the projects at a time, from the tick to its settling. */
function useWhereWrites(bot: ConnectorBotKey, installKey: string) {
  const save = useJiraWhereSave(bot, installKey);
  const slot = useWriteSlot<"where">();
  // What is being saved, which is drawn until its save has settled.
  const [sent, setSent] = useState<readonly string[] | null>(null);
  function write(scopeKeys: readonly string[]): void {
    const release = slot.take("where");
    if (release === null) return;
    setSent(scopeKeys);
    void save
      .mutateAsync(scopeKeys)
      .catch(() => undefined)
      .finally(() => {
        setSent(null);
        release();
      });
  }
  return {
    sent,
    write,
    /** What the last save sent, where it failed. */
    refused: save.isError && sent === null ? save.variables : null,
  };
}

/** What the closed control says: the ticked projects, or what none means. */
function whereLabel(
  picked: readonly string[],
  projects: BotTriggerScopeOptions["options"],
  state: ListedMentionChoice["state"],
): string {
  if (picked.length === 0) return state === "removed" ? "None" : ALL_PROJECTS;
  const names = picked.flatMap((key) =>
    projects.filter((project) => project.key === key).map(({ label }) => label),
  );
  // A list with a name missing is counted: it can't be read out.
  if (names.length < picked.length)
    return picked.length === 1 ? "1 project" : `${picked.length} projects`;
  return names.join(", ");
}

function useWhereRead(bot: ConnectorBotKey) {
  const reads = useMentionReads(bot, false);
  const unread = reads.unread("jira");
  const service = unread
    ? undefined
    : reads.lastKnown.find(({ provider }) => provider === "jira");
  const failure = whereUnread(
    unread
      ? { ...reads, failed: true, retry: () => reads.retryService("jira") }
      : reads,
  );
  return { service, failure, canEdit: reads.facts.canEdit };
}

/** "Where": every project, or the ticked ones. Each tick saves at once. */
function Where(props: {
  readonly bot: ConnectorBotKey;
  readonly installKey: string;
  readonly locked: boolean;
}): ReactNode {
  const { bot, installKey } = props;
  const { service, failure, canEdit } = useWhereRead(bot);
  const { sent, write, refused } = useWhereWrites(bot, installKey);
  const where = service?.where ?? null;
  const places = useBotTriggerScopeOptions({
    bot,
    provider: "jira",
    installKey,
    scopeKind: where?.optionsKind ?? "project",
    enabled: where !== null,
  });
  const choice = service?.choice ?? null;
  const stored = choice === null ? [] : storedScopes(choice);
  const picked =
    sent === null
      ? stored.map(({ scopeKey }) => scopeKey)
      : sent.filter((key) => key !== "all");
  const projects = places.options.filter(({ key }) => key !== "all");
  // A ticked project on a later page is read for, so that it has its name.
  useNextPages(
    places,
    picked.some((key) => !projects.some((project) => project.key === key)),
  );
  // A server that keeps no choice for this bot's app draws no control.
  if (choice === null)
    return failure === null ? null : (
      <div className="flex min-w-0 flex-col gap-1.5 px-3.5 py-3">
        <span className="text-ui-sm text-foreground">Where</span>
        {failure}
      </div>
    );
  const label = whereLabel(picked, projects, choice.state);
  // A save whose answer was lost may have landed: then nothing failed.
  const failed = refused !== null && !isStored(refused, choice);
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-3.5 py-3">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="text-ui-sm text-foreground">Where</span>
        {props.locked || !canEdit ? (
          <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
            {label}
          </span>
        ) : (
          <WhereMenu
            label={label}
            picked={picked}
            everywhere={picked.length === 0 && choice.state !== "removed"}
            saving={sent !== null}
            places={places}
            projects={projects}
            onWrite={write}
          />
        )}
      </div>
      {failed ? (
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
      <div className="flex min-w-0 flex-col px-3.5 py-0.5 has-[>div:empty]:hidden">
        <div className="flex min-w-0 flex-col [&>section]:border-t-0">
          <BotServiceAudience bot={bot} provider="jira" locked={locked} />
          <BotKnownPeople bot={bot} provider="jira" locked={locked} />
        </div>
      </div>
      <Hears bot={bot} installKey={installKey} locked={locked} />
      {installKey === null ? null : (
        <Where bot={bot} installKey={installKey} locked={locked} />
      )}
    </div>
  );
}

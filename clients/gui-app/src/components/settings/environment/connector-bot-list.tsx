import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { connectorMentionPrefix } from "@traycer/protocol/environment/connector-mention-text";
import {
  createContext,
  use,
  useCallback,
  useLayoutEffect,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { Search } from "lucide-react";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { githubNameOnly } from "@traycer/protocol/environment/connector-github-usage";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { useHoverCapable } from "@/components/chat/segments/image-generation/use-hover-capable";
import { SelectionActionBar } from "@/components/settings/controls/selection-action-bar";
import { SelectionCheckbox } from "@/components/settings/controls/selection-checkbox";
import type { ChannelService } from "@/components/task-bots/bot-channels/channel-row";
import { PauseFailure } from "@/components/task-bots/bot-channels/service-row";
import { Input } from "@/components/ui/input";
import { SelectAllToggle } from "@/components/ui/select-all-toggle";
import {
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import type { ServicePause } from "@/hooks/bot-connectors/use-bot-places";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { BotActivityFilter, BotTime } from "./bot-activity-filter";
import { removals } from "./bulk-removal/registry";
import { matchingBots, type BotFilter } from "./bot-activity";
import { BotRemovalQuestion } from "./bot-removal-question";
import type { ConnectorUse } from "./connector-list-model";
import { UsageBotMascot } from "./usage-bot-mascot";
import { useUsageBotLinks } from "./use-usage-bot-links";

interface ListProps {
  readonly usedBy: ConnectorUse;
  readonly provider: ChannelService;
  readonly tasks: ReadonlyMap<string, string>;
  readonly canEdit: boolean;
  readonly children: (bots: readonly ConnectorUsageBot[]) => ReactNode;
}
interface Selection {
  readonly now: number;
  readonly hover: boolean;
  readonly tasks: ReadonlyMap<string, string>;
  readonly selecting: boolean;
  readonly selected: ReadonlySet<string>;
  readonly failures: ReadonlyMap<string, string>;
  readonly editable: (bot: ConnectorUsageBot) => boolean;
  readonly selectable: (bot: ConnectorUsageBot) => boolean;
  readonly toggle: (keys: readonly string[]) => void;
  readonly report: (id: string, denied: boolean) => void;
}
const ListContext = createContext<Selection | null>(null);

export function ConnectorBotRows(props: ListProps): ReactNode {
  const viewer = useBotConnectorViewer();
  const key = JSON.stringify([
    viewer.userId,
    viewer.signIn?.session,
    props.provider,
    props.usedBy.environmentId,
    props.usedBy.installKey,
  ]);
  return <BotList key={key} {...props} viewer={viewer} />;
}

function BotList({
  usedBy,
  provider,
  tasks,
  canEdit,
  viewer,
  children,
}: ListProps & { readonly viewer: BotConnectorViewer }): ReactNode {
  const now = useSampledNow();
  const hover = useHoverCapable();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<BotFilter>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [locked, setLocked] = useState<ReadonlySet<string>>(new Set());
  const [asked, setAsked] = useState<readonly ConnectorUsageBot[] | null>(null);
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  const report = useCallback((key: string, denied: boolean) => {
    setLocked((previous) => {
      if (previous.has(key) === denied) return previous;
      const next = new Set(previous);
      if (denied) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const removal = removals[provider];
  const service = connectorProviderLabel(provider);
  const editable = (bot: ConnectorUsageBot) =>
    (bot.canEdit ?? (provider === "slack" ? canEdit : true)) &&
    !locked.has(usageBotKey(bot));
  const selectable = (bot: ConnectorUsageBot) =>
    !!removal &&
    viewer.ready &&
    editable(bot) &&
    ((provider !== "jira" && provider !== "teams") ||
      usedBy.inChannels?.has(usageBotKey(bot)) === true) &&
    !(provider === "github" && githubNameOnly(bot));
  const query = search.trim().toLowerCase();
  const bots = usedBy.bots;
  const found = query
    ? bots.filter((bot) =>
        [
          bot.title,
          tasks.get(bot.taskId),
          ...(bot.github?.mentions.map((m) =>
            m.name ? connectorMentionPrefix(m.name) : null,
          ) ?? []),
        ].some((name) => name?.toLowerCase().includes(query)),
      )
    : bots;
  const hasActivity = bots.some((bot) => bot.activity !== undefined);
  const shown = matchingBots(found, now, hasActivity ? filter : null);
  const selectedBots = bots.filter(
    (bot) => checked.has(usageBotKey(bot)) && selectable(bot),
  );
  const visible = shown.filter(selectable).map(usageBotKey);
  const selecting = selectedBots.length > 0;
  function toggle(keys: readonly string[]) {
    const next = new Set(selectedBots.map(usageBotKey));
    const clear = keys.every((key) => next.has(key));
    for (const key of keys)
      if (clear) next.delete(key);
      else next.add(key);
    setChecked(next);
  }
  const selection = {
    now,
    tasks,
    hover,
    selecting,
    selected: checked,
    failures,
    editable,
    selectable,
    toggle,
    report,
  };
  const [removing, setRemoving] = useState(false);
  const current =
    removing ||
    asked?.every((bot) =>
      selectedBots.some(
        (selected) => usageBotKey(bot) === usageBotKey(selected),
      ),
    );
  if (asked && !current) setAsked(null);
  return (
    <ListContext value={selection}>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 py-2">
        <div className="relative mr-auto min-w-0 basis-40 grow sm:max-w-56">
          <Search
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            className="pl-7"
            placeholder="Search bots"
            aria-label="Search bots"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        {selecting ? (
          <SelectAllToggle
            selectableCount={visible.length}
            selectedCount={visible.filter((k) => checked.has(k)).length}
            disabled={false}
            accessibleLabel="Select all"
            testId="select-visible-bots"
            onToggle={() => toggle(visible)}
          />
        ) : null}
        {hasActivity ? (
          <BotActivityFilter
            userId={viewer.userId}
            bots={found}
            now={now}
            value={filter}
            onChange={setFilter}
          />
        ) : null}
      </div>
      {shown.length === 0 ? (
        <div role="status" className="py-2 text-ui-sm text-muted-foreground">
          No matches
        </div>
      ) : (
        children(shown)
      )}
      {selecting ? (
        <SelectionActionBar
          placement="sticky"
          barRef={null}
          testIdPrefix="service-bot"
          count={selectedBots.length}
          verb="Remove"
          nouns={{ one: "from " + service, many: "from " + service }}
          blockedReason={null}
          onClear={() => setChecked(new Set())}
          onAction={() => setAsked(selectedBots)}
        />
      ) : null}
      {asked && current && removal ? (
        <BotRemovalQuestion
          useRemoval={removal}
          service={service}
          usedBy={usedBy}
          bots={asked}
          tasks={tasks}
          now={now}
          onStart={() => setRemoving(true)}
          onClose={() => setAsked(null)}
          onResult={(failed) => {
            setRemoving(false);
            setFailures(failed);
            setChecked(new Set(failed.keys()));
            setAsked(null);
            if (failed.size) {
              setSearch("");
              setFilter(null);
            }
          }}
        />
      ) : null}
    </ListContext>
  );
}

export interface BotMenuActions {
  readonly select: (() => void) | null;
}

export function ServiceBotRow(props: {
  readonly bot: ConnectorUsageBot;
  readonly observe: Ref<HTMLLIElement>;
  readonly pause: ServicePause | null;
  readonly denied: boolean;
  readonly lines?: ReactNode;
  readonly readOnlyMenu: ReactNode;
  readonly renderMenu: (actions: BotMenuActions) => ReactNode;
}): ReactNode {
  const { bot, observe, pause, denied, lines, renderMenu } = props;
  const state = use(ListContext);
  if (!state) throw new Error("Service bot outside a connector list");
  const { report, selecting, hover } = state;
  const key = usageBotKey(bot);
  useLayoutEffect(() => report(key, denied), [report, key, denied]);
  const editable = !denied && state.editable(bot);
  const selectable = !denied && state.selectable(bot);
  const selected = selectable && state.selected.has(key);
  const toggle = () => state.toggle([key]);

  const actions = menuActions(hover, selectable, toggle);
  const menu = editable ? renderMenu(actions) : props.readOnlyMenu;
  const task = state.tasks.get(bot.taskId);
  const failed = state.failures.get(key);
  return (
    <li
      ref={observe}
      className={cn(
        "group/selectable-row @container relative flex min-h-11 min-w-0 flex-wrap items-center gap-x-1 sm:gap-x-2 rounded-lg py-1.5 text-ui-sm hover:bg-foreground/5 focus-within:bg-foreground/5 has-[[aria-expanded=true]]:bg-foreground/5",
        selected && "bg-primary/10",
      )}
    >
      <span
        className={cn(
          "relative z-10 sm:ml-1 flex w-4 shrink-0 focus-within:[&>button]:opacity-100 group-focus-within/selectable-row:[&>button]:opacity-100",
          !selecting &&
            "pointer-events-none group-hover/selectable-row:pointer-events-auto",
        )}
      >
        {selectable ? (
          <SelectionCheckbox
            label={"Select " + bot.title}
            description={null}
            checked={selected}
            canSelect
            atRest={selecting ? "shown" : "hidden"}
            onToggle={toggle}
            testId="service-bot-select"
          />
        ) : null}
      </span>
      <UsageBotMascot bot={bot} />
      <div className="flex min-w-0 flex-1 flex-col @max-[12rem]:order-last @max-[12rem]:basis-full sm:flex-row sm:items-center sm:gap-2">
        <BotLabel
          bot={bot}
          task={task}
          pause={pause}
          failed={failed}
          selecting={selecting}
          lines={lines}
        />
        <BotTime bot={bot} now={state.now} />
      </div>
      <RowButton {...{ bot, selectable, editable, selecting, toggle }} />
      <div
        className={cn(
          "relative ml-auto flex min-w-8 shrink-0 justify-center [&>button]:mr-0",
          hover &&
            "pointer-events-none opacity-0 group-focus-within/selectable-row:pointer-events-auto group-focus-within/selectable-row:opacity-100 group-hover/selectable-row:pointer-events-auto group-hover/selectable-row:opacity-100 has-[[aria-expanded=true]]:opacity-100",
        )}
      >
        {!selecting ? menu : null}
      </div>
    </li>
  );
}

function BotLabel({
  bot,
  task,
  pause,
  failed,
  lines,
  selecting,
}: {
  readonly bot: ConnectorUsageBot;
  readonly task: string | undefined;
  readonly pause: ServicePause | null;
  readonly failed: string | undefined;
  readonly selecting: boolean;
  readonly lines: ReactNode;
}) {
  return (
    <div className="min-w-0 sm:flex-1">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span className="min-w-0 wrap-anywhere max-sm:line-clamp-2 sm:truncate">
          {bot.title}
        </span>
        {task ? (
          <span className="truncate text-ui-xs text-muted-foreground">
            {task}
          </span>
        ) : null}
      </div>
      {pause?.paused ? (
        <div className="text-ui-xs text-muted-foreground">Paused</div>
      ) : null}
      <PauseFailure pause={pause} />
      <div
        className="relative pointer-events-none z-1 flex flex-col items-start [&_button]:pointer-events-auto"
        inert={selecting}
      >
        {lines}
      </div>
      {failed ? (
        <div role="alert" className="text-ui-xs text-destructive">
          {failed}
        </div>
      ) : null}
    </div>
  );
}
function menuActions(
  hover: boolean,
  selectable: boolean,
  toggle: () => void,
): BotMenuActions {
  return { select: !hover && selectable ? toggle : null };
}

function RowButton({
  bot,
  selectable,
  editable,
  selecting,
  toggle,
}: {
  readonly bot: ConnectorUsageBot;
  readonly selectable: boolean;
  readonly editable: boolean;
  readonly selecting: boolean;
  readonly toggle: () => void;
}) {
  const links = useUsageBotLinks();
  const busy =
    links.opened?.taskId === bot.taskId &&
    links.opened.botChatId === bot.botChatId;
  return (
    <>
      {(selecting ? selectable : editable) ? (
        <button
          type="button"
          aria-label={
            selecting
              ? "Toggle selection for " + bot.title
              : "Edit " + bot.title
          }
          aria-disabled={(!selecting && links.editing) || undefined}
          className={cn(
            "absolute inset-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring",
            selecting && "z-10",
          )}
          onClick={(event) => {
            if (selecting) toggle();
            else if (!links.editing)
              links.edit(bot, "channels", event.currentTarget, null);
          }}
        >
          {busy ? <MutedAgentSpinner /> : null}
        </button>
      ) : null}
    </>
  );
}

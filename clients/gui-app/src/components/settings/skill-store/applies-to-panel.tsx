import { useId, useState, type ReactNode, type RefObject } from "react";
import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import {
  Bot,
  ChevronDown,
  Layers,
  Search,
  User,
  Users,
  type LucideIcon,
} from "lucide-react";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  useSkillPlacesQuery,
  type SkillPlacesPages,
} from "@/hooks/skill-store/use-skill-places-query";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import {
  consequenceLine,
  isOpenable,
  isTicked,
  openablePart,
  placesByTask,
  placesOf,
  taskOrBotKey,
  taskOrBotOf,
  tick,
  type AppliesTo,
  type AppliesToBox,
  type PlacesOfTask,
} from "@/lib/skill-store/skill-applies-to";
import {
  WHO_GETS_IT,
  reachWords,
  type TaskOrBotPlace,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { InfoTip } from "./info-tip";
import { placeValue } from "./skill-table-model";
import { unavailableAria } from "./unavailable-aria";

/** Each search goes to the server, so typing sends one once the person pauses. */
const SEARCH_DEBOUNCE_MS = 200;

/** About a row: the next page is asked for before the list runs out. */
const NEXT_PAGE_MARGIN_PX = 36;

/**
 * "Who gets it" as a button with its words, opening the panel that changes
 * it: in an opened skill's header, after "Who gets it" in muted words, and as
 * a field of Add skill, named by the field's label. The caller holds whether
 * it is open. The panel starts from `appliesTo`. `appliesNow` is where the
 * skill applies now, from which the panel says who loses it; null for a
 * skill not added yet, which nobody has. `trigger` names the button, where a
 * question asked after the panel closes returns the keyboard. `disabled`, while
 * a write is on its way, and `unavailable`, which also says why
 * (`unavailableAria`), draw the button off with `aria-disabled` and it opens
 * nothing: the button gets the focus back from the panel whose choice was
 * sent, and a native `disabled` would drop it to the dialog behind.
 */
export function AppliesToPopover({
  trigger,
  ...props
}: {
  readonly environment: SkillsPickEnvironment;
  readonly appliesTo: AppliesTo;
  readonly appliesNow: AppliesTo | null;
  readonly place: "header" | { readonly labelledBy: string };
  readonly trigger: RefObject<HTMLButtonElement | null> | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly disabled: boolean;
  readonly unavailable: string | null;
  readonly pending: boolean;
  readonly onApply: (appliesTo: AppliesTo) => void;
}): ReactNode {
  const wordsId = useId();
  const { place } = props;
  const words = reachWords(placesOf(props.appliesTo), props.environment.name);
  const off = props.disabled || props.unavailable !== null;
  return (
    <span className="flex max-w-full min-w-0 items-center gap-1.5">
      <Popover
        open={props.unavailable === null && props.open}
        onOpenChange={(open) => {
          if (!open || !off) props.onOpenChange(open);
        }}
      >
        <TooltipWrapper
          label={props.unavailable}
          side="bottom"
          sideOffset={undefined}
          align="start"
        >
          <PopoverTrigger asChild>
            <Button
              ref={trigger}
              type="button"
              variant="outline"
              size={place === "header" ? "xs" : "sm"}
              aria-disabled={off || undefined}
              {...unavailableAria(props.unavailable)}
              aria-labelledby={
                place === "header"
                  ? undefined
                  : `${place.labelledBy} ${wordsId}`
              }
              className="max-w-full min-w-0 shrink aria-disabled:opacity-50"
            >
              {place === "header" ? (
                <span className="font-normal text-muted-foreground">
                  {WHO_GETS_IT}
                </span>
              ) : null}
              <span id={wordsId} className="min-w-0 truncate">
                {words.text}
              </span>
              <ChevronDown
                aria-hidden
                data-icon="inline-end"
                className="text-muted-foreground"
              />
            </Button>
          </PopoverTrigger>
        </TooltipWrapper>
        <PopoverContent
          align="start"
          aria-label={WHO_GETS_IT}
          className="w-[min(90vw,22.5rem)]"
        >
          <AppliesToPanel
            environment={props.environment}
            start={props.appliesTo}
            appliesNow={props.appliesNow}
            onCancel={() => props.onOpenChange(false)}
            onApply={props.onApply}
          />
        </PopoverContent>
      </Popover>
      {props.pending ? <MutedAgentSpinner /> : null}
    </span>
  );
}

/** "Who gets it" of a skill not added yet, in Add skill, beside its name `labelledBy`. */
export function NewSkillAppliesTo(props: {
  readonly environment: SkillsPickEnvironment;
  readonly labelledBy: string;
  readonly appliesTo: AppliesTo;
  readonly disabled: boolean;
  readonly onApply: (appliesTo: AppliesTo) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <AppliesToPopover
      environment={props.environment}
      appliesTo={props.appliesTo}
      appliesNow={null}
      place={{ labelledBy: props.labelledBy }}
      trigger={null}
      open={open}
      onOpenChange={setOpen}
      disabled={props.disabled}
      unavailable={null}
      pending={false}
      onApply={(appliesTo) => {
        setOpen(false);
        props.onApply(appliesTo);
      }}
    />
  );
}

/**
 * Mounted only while the popover is open, so each opening starts from where
 * the skill applies, with nothing searched, and reads nothing while closed.
 * Those tasks and bots stand on top until it closes, since the list may load
 * them only pages later. One this person cannot open keeps the skill whatever
 * is applied, so its box is off. Apply is not turned off while the choice is
 * written: the panel is closing then, and Apply still holds the focus the
 * button is to get back.
 */
function AppliesToPanel(props: {
  readonly environment: SkillsPickEnvironment;
  readonly start: AppliesTo;
  readonly appliesNow: AppliesTo | null;
  readonly onCancel: () => void;
  readonly onApply: (appliesTo: AppliesTo) => void;
}): ReactNode {
  const { environment } = props;
  const [selection, setSelection] = useState<AppliesTo | null>(() =>
    openablePart(props.start),
  );
  const [onTop] = useState(() => placesByTask(props.start));
  const [search, setSearch] = useState("");
  const typed = search.trim();
  const query = useDebouncedValue(typed, SEARCH_DEBOUNCE_MS);
  const line =
    selection === null || props.appliesNow === null
      ? null
      : consequenceLine(props.appliesNow, selection, environment.name);
  const onTick = (box: AppliesToBox, ticked: boolean): void =>
    setSelection((current) => tick(current, box, ticked));
  return (
    <>
      <PopoverTitle className="ms-2">{WHO_GETS_IT}</PopoverTitle>
      <div className="flex flex-col gap-px">
        <WideBox
          box={{ kind: "environment" }}
          icon={environment.personal ? User : Users}
          environment={environment}
          selection={selection}
          onTick={onTick}
        />
        {environment.personal ? null : (
          <WideBox
            box={{ kind: "all_users" }}
            icon={Users}
            environment={environment}
            selection={selection}
            onTick={onTick}
          />
        )}
      </div>
      <Separator />
      <InputGroup variant="search">
        <InputGroupAddon align="inline-start">
          <Search className="size-3.5" aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search for specific bots and tasks"
          aria-label="Search for specific bots and tasks"
          autoComplete="off"
          spellCheck={false}
        />
      </InputGroup>
      <TaskAndBotBoxes
        environment={environment}
        typed={typed}
        query={query}
        onTop={onTop}
        selection={selection}
        onTick={onTick}
      />
      {line === null ? null : (
        <p className="rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-ui-xs text-warning-foreground">
          {line}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={props.onCancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={selection === null}
          onClick={() => {
            if (selection !== null) props.onApply(selection);
          }}
        >
          Apply
        </Button>
      </div>
    </>
  );
}

/** "All of …" or "… and Personal": a box, its words, and an information mark saying who that is. */
function WideBox(props: {
  readonly box: Extract<
    AppliesTo,
    { readonly kind: "environment" | "all_users" }
  >;
  readonly icon: LucideIcon;
  readonly environment: SkillsPickEnvironment;
  readonly selection: AppliesTo | null;
  readonly onTick: (box: AppliesToBox, ticked: boolean) => void;
}): ReactNode {
  const words = reachWords(placesOf(props.box), props.environment.name);
  const Icon = props.icon;
  return (
    <div className="flex min-w-0 items-center gap-2 pe-2">
      <label className="flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md px-2 hover:bg-foreground/5">
        <Checkbox
          checked={isTicked(props.selection, props.box)}
          onCheckedChange={(checked) =>
            props.onTick(props.box, checked === true)
          }
        />
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{words.text}</span>
      </label>
      <InfoTip label={words.tooltip} mark="info" side="top" />
    </div>
  );
}

/**
 * The environment's tasks and bots this person can open, whose name holds what
 * is searched, a page at a time as the list is scrolled; with nothing searched,
 * `onTop` before them. Until what is typed is answered, the rows of the search
 * before stay in sight and cannot be used. The search answers the environment's
 * own row too, which is not a box here.
 */
function TaskAndBotBoxes(props: {
  readonly environment: SkillsPickEnvironment;
  /** What the search box holds, which `query` follows once typing pauses. */
  readonly typed: string;
  readonly query: string;
  readonly onTop: readonly PlacesOfTask[];
  readonly selection: AppliesTo | null;
  readonly onTick: (box: AppliesToBox, ticked: boolean) => void;
}): ReactNode {
  const { environment } = props;
  const list = useSkillPlacesQuery({
    query: props.query,
    kind: "all",
    environmentId: environment.environmentId,
    taskId: null,
  });
  /** The search whose rows these are. */
  const query = list.data?.pages[0].query ?? props.query;
  const waits = query !== props.typed;
  const onTop = query === "" ? props.onTop : [];
  const keysOnTop = new Set(
    onTop.flatMap(({ places }) => places.map(taskOrBotKey)),
  );
  const others = list.data?.pages
    .flatMap((page) => page.rows)
    .flatMap((row) => taskOrBotOf(row) ?? [])
    .filter((place) => !keysOnTop.has(taskOrBotKey(place)));
  if (others?.length === 0 && onTop.length === 0) {
    // The search before had no rows to keep, and says nothing of this one.
    if (list.isPlaceholderData) return <Loading />;
    return query === "" ? null : (
      <p role="status" className="px-2 text-muted-foreground">
        No matches
      </p>
    );
  }
  const box = (place: TaskOrBotPlace) => (
    <PlaceBox
      key={taskOrBotKey(place)}
      place={place}
      label={placeValue(environment, place).label}
      selection={props.selection}
      onTick={props.onTick}
    />
  );
  return (
    <>
      <div
        // Each search's rows start at the top.
        key={query}
        // A tick on one of these could be on a row the next answer no longer
        // shows.
        inert={waits}
        onScroll={(event) => {
          // A failed page waits for its Retry rather than being asked again
          // on every scroll.
          if (!list.hasNextPage || list.isFetchNextPageError) return;
          const pane = event.currentTarget;
          const left = pane.scrollHeight - pane.clientHeight - pane.scrollTop;
          if (left <= NEXT_PAGE_MARGIN_PX)
            void list.fetchNextPage({ cancelRefetch: false });
        }}
        className="max-h-60 min-h-0 overflow-y-auto overscroll-contain"
      >
        {onTop.map(({ under, places }) => (
          // Apart, or a task with its own box reads as one of the task above.
          <ul
            key={taskOrBotKey(places[0])}
            className="flex flex-col gap-px not-first:mt-2"
          >
            {under === null ? null : (
              <li className="truncate px-2 pt-1 text-ui-xs text-muted-foreground">
                {under}
              </li>
            )}
            {places.map(box)}
          </ul>
        ))}
        {onTop.length > 0 && others?.length !== 0 ? (
          <Separator className="my-1" />
        ) : null}
        {others === undefined ? null : (
          <ul className="flex flex-col gap-px">{others.map(box)}</ul>
        )}
        <ListEnd list={list} />
      </div>
      {waits ? (
        // Said, not shown: the rows look the same while they wait.
        <p role="status" className="sr-only">
          Loading…
        </p>
      ) : null}
    </>
  );
}

/** Under the rows there are: that more are on their way, or could not be loaded. */
function ListEnd(props: {
  readonly list: UseInfiniteQueryResult<SkillPlacesPages>;
}): ReactNode {
  const { list } = props;
  if (list.isPending || list.isFetchingNextPage) return <Loading />;
  if (list.isLoadingError)
    return <LoadFailed onRetry={() => void list.refetch()} />;
  return list.isFetchNextPageError ? (
    <LoadFailed onRetry={() => void list.fetchNextPage()} />
  ) : null;
}

function PlaceBox(props: {
  readonly place: TaskOrBotPlace;
  readonly label: string;
  readonly selection: AppliesTo | null;
  readonly onTick: (box: AppliesToBox, ticked: boolean) => void;
}): ReactNode {
  const { place } = props;
  const canOpen = isOpenable(place);
  return (
    <li>
      <label
        className={cn(
          "flex h-9 min-w-0 items-center gap-2.5 rounded-md px-2",
          canOpen && "cursor-pointer hover:bg-foreground/5",
        )}
      >
        <Checkbox
          disabled={!canOpen}
          checked={isTicked(props.selection, place)}
          onCheckedChange={(checked) => props.onTick(place, checked === true)}
        />
        <PlaceIcon kind={place.kind} />
        <span className="min-w-0 flex-1 truncate">{props.label}</span>
      </label>
    </li>
  );
}

function PlaceIcon(props: { readonly kind: "factory" | "bot" }): ReactNode {
  const className = "size-4 shrink-0 text-muted-foreground";
  return props.kind === "bot" ? (
    <Bot aria-hidden className={className} />
  ) : (
    <Layers aria-hidden className={className} />
  );
}

function Loading(): ReactNode {
  return (
    <p
      role="status"
      className="flex items-center gap-2 px-2 py-2 text-muted-foreground"
    >
      <MutedAgentSpinner />
      Loading…
    </p>
  );
}

function LoadFailed(props: { readonly onRetry: () => void }): ReactNode {
  return (
    <div className="px-2 py-2">
      <TeamReadFailed message="Couldn't load." onRetry={props.onRetry} />
    </div>
  );
}

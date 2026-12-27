import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import { ChevronDown, Search } from "lucide-react";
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
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { SelectTrigger } from "@/components/ui/select";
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
  isTaskOf,
  onlyOf,
  pickedAfterPress,
  pickedAtFirst,
  placesByTask,
  placesOf,
  reaches,
  taskOrBotKey,
  taskOrBotOf,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
import {
  WHO_GETS_IT,
  reachWords,
  type TaskOrBotPlace,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { WORD_BOX } from "./choice-select";
import { placeValue } from "./skill-table-model";
import { SkillValueMark } from "./skill-value-mark";
import { unavailableAria } from "./unavailable-aria";

/** Each search goes to the server, so typing sends one once the person pauses. */
const SEARCH_DEBOUNCE_MS = 200;

/** Beside a ticked task: its bots have the skill through it. */
const WHOLE_TASK = "Whole task";

/** About a row: the next page is asked for before the list runs out. */
const NEXT_PAGE_MARGIN_PX = 36;

/**
 * "Who gets it" as a button with its words, opening the panel that changes
 * it: in an opened skill's header, after "Who gets it" in muted words, and for
 * skills not here yet as a field or a word of a sentence, named by its label. The caller holds whether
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
  readonly place:
    | "header"
    | {
        readonly labelledBy: string;
        /** A `field` of a form, a `word` of running text, or a button of its own (`outline`). */
        readonly look: "field" | "word" | "outline";
      };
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
  const places = placesOf(props.appliesTo);
  const words = reachWords(places, props.environment.name);
  const isOff = props.disabled || props.unavailable !== null;
  const off = {
    "aria-disabled": isOff || undefined,
    ...unavailableAria(props.unavailable),
  };
  const picked = (
    <>
      {places[0].kind === "bot" ? (
        <PlaceMark environment={props.environment} place={places[0]} />
      ) : null}
      <span
        id={wordsId}
        className={cn(
          "min-w-0 truncate",
          // The button's own baseline, also after a mark.
          place !== "header" && "self-baseline",
        )}
      >
        {words.text}
      </span>
    </>
  );
  return (
    <span
      className={cn(
        "max-w-full min-w-0 items-center gap-1.5",
        place !== "header" && place.look === "word"
          ? cn("inline-flex", WORD_BOX)
          : "flex",
        place !== "header" && place.look === "field" && "w-full",
      )}
    >
      <Popover
        open={props.unavailable === null && props.open}
        onOpenChange={(open) => {
          if (!open || !isOff) props.onOpenChange(open);
        }}
      >
        <TooltipWrapper
          label={props.unavailable}
          side="bottom"
          sideOffset={undefined}
          align="start"
        >
          {place === "header" ? (
            <PopoverTrigger asChild>
              <Button
                ref={trigger}
                type="button"
                variant="outline"
                size="xs"
                {...off}
                className="max-w-full min-w-0 shrink aria-disabled:opacity-50"
              >
                <span className="font-normal text-muted-foreground">
                  {WHO_GETS_IT}
                </span>
                {picked}
                <ChevronDown
                  aria-hidden
                  data-icon="inline-end"
                  className="text-muted-foreground"
                />
              </Button>
            </PopoverTrigger>
          ) : (
            <SelectTrigger
              ref={trigger}
              popup="dialog"
              size="sm"
              variant={place.look}
              aria-labelledby={`${place.labelledBy} ${wordsId}`}
              {...off}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {picked}
              </span>
            </SelectTrigger>
          )}
        </TooltipWrapper>
        <PopoverContent
          align="start"
          aria-label={WHO_GETS_IT}
          className="w-[min(90vw,24rem)]"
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

/** "Who gets it" of skills not here yet: in Add skill, and in Sources for those a repository adds later. */
export function NewSkillAppliesTo(props: {
  readonly environment: SkillsPickEnvironment;
  readonly look: "field" | "word" | "outline";
  /** The id of its name. */
  readonly labelledBy: string;
  readonly appliesTo: AppliesTo;
  readonly disabled: boolean;
  /** Why this person may not change it; null for one who may. */
  readonly unavailable: string | null;
  readonly onApply: (appliesTo: AppliesTo) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <AppliesToPopover
      environment={props.environment}
      appliesTo={props.appliesTo}
      appliesNow={null}
      place={{ labelledBy: props.labelledBy, look: props.look }}
      trigger={null}
      open={open}
      onOpenChange={setOpen}
      disabled={props.disabled}
      unavailable={props.unavailable}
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
 * the skill applies. The tasks and bots that are ticked stay so while a wide
 * choice is looked at. Apply is not turned off while the choice is written: the
 * panel is closing then, and Apply still holds the focus the button is to get
 * back.
 */
function AppliesToPanel(props: {
  readonly environment: SkillsPickEnvironment;
  readonly start: AppliesTo;
  readonly appliesNow: AppliesTo | null;
  readonly onCancel: () => void;
  readonly onApply: (appliesTo: AppliesTo) => void;
}): ReactNode {
  const { environment, start } = props;
  const all = reachWords([{ kind: "environment" }], environment.name);
  const buttons = useRef<HTMLDivElement>(null);
  const [kind, setKind] = useState(start.kind);
  const [picked, setPicked] = useState(() => pickedAtFirst(start));
  const choice = kind === "only" ? onlyOf(picked) : { kind };
  const line =
    choice === null || props.appliesNow === null
      ? null
      : consequenceLine(props.appliesNow, choice, environment.name);
  return (
    <>
      {/* Scrolls in a window too low for all of it, up to the edges of the
          panel, and leaves the line and the buttons in view. */}
      <div className="-mx-2.5 -mt-2.5 flex min-h-0 flex-col gap-2.5 overflow-y-auto overscroll-contain px-2.5 pt-2.5">
        <PopoverTitle className="ms-2">{WHO_GETS_IT}</PopoverTitle>
        <RadioGroup
          aria-label={WHO_GETS_IT}
          value={kind}
          onValueChange={(value) => {
            if (
              value === "environment" ||
              value === "all_users" ||
              value === "only"
            )
              setKind(value);
          }}
          onKeyDown={(press) => {
            if (press.key !== "Tab" || !press.shiftKey) return;
            // The first stop: round to the last, as Tab goes the other way. The
            // group steps aside for this key, so the popover's own round misses it.
            press.preventDefault();
            const enabled =
              buttons.current?.querySelectorAll<HTMLElement>("button:enabled");
            enabled?.item(enabled.length - 1).focus();
          }}
        >
          <div className="flex flex-col gap-px">
            <Choice kind="environment" label={all.text} who={all.tooltip} />
            {environment.personal ? null : (
              <Choice
                kind="all_users"
                label={
                  reachWords([{ kind: "all_users" }], environment.name).text
                }
                who="Also each member's own agents."
              />
            )}
            <Choice
              kind="only"
              label="Only some tasks and bots"
              who="Pick whole tasks or single bots."
            />
          </div>
        </RadioGroup>
        {kind === "only" ? (
          <TasksAndBots
            environment={environment}
            start={start}
            picked={picked}
            onPress={(place) =>
              setPicked((current) => pickedAfterPress(current, place))
            }
          />
        ) : null}
      </div>
      {line === null ? null : (
        <p className="rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-ui-xs text-warning-foreground">
          {line}
        </p>
      )}
      <div ref={buttons} className="flex items-center justify-end gap-2">
        {kind === "only" ? (
          <span className="me-auto ps-2 text-ui-xs text-muted-foreground tabular-nums">
            {picked.length} chosen
          </span>
        ) : null}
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
          disabled={choice === null}
          onClick={() => {
            if (choice !== null) props.onApply(choice);
          }}
        >
          Apply
        </Button>
      </div>
    </>
  );
}

/** One of the choices of who gets the skill, over a line saying who that is. */
function Choice(props: {
  readonly kind: AppliesTo["kind"];
  readonly label: string;
  readonly who: string;
}): ReactNode {
  const id = useId();
  const whoId = useId();
  return (
    <label
      htmlFor={id}
      className="flex min-w-0 cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 hover:bg-foreground/5 has-data-[state=checked]:bg-foreground/5"
    >
      <RadioGroupItem
        id={id}
        value={props.kind}
        aria-label={props.label}
        aria-describedby={whoId}
        className="mt-0.5"
      />
      <span className="flex min-w-0 flex-1 flex-col wrap-anywhere">
        <span>{props.label}</span>
        <span id={whoId} className="text-ui-xs text-muted-foreground">
          {props.who}
        </span>
      </span>
    </label>
  );
}

/**
 * The search for tasks and bots, and its list. What is ticked when the list
 * opens stands on top until it closes, since the search may answer it only
 * pages later, and with it what this person cannot open of `start`, which
 * keeps the skill whatever is applied.
 */
function TasksAndBots(props: {
  readonly environment: SkillsPickEnvironment;
  readonly start: AppliesTo;
  readonly picked: readonly TaskOrBotPlace[];
  readonly onPress: (place: TaskOrBotPlace) => void;
}): ReactNode {
  const { start } = props;
  const [onTop] = useState(() => [
    ...props.picked,
    ...(start.kind === "only"
      ? start.places.filter((place) => !isOpenable(place))
      : []),
  ]);
  const [search, setSearch] = useState("");
  const typed = search.trim();
  const query = useDebouncedValue(typed, SEARCH_DEBOUNCE_MS);
  return (
    <>
      <Separator />
      <InputGroup variant="search">
        <InputGroupAddon align="inline-start">
          <Search className="size-3.5" aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search tasks and bots"
          aria-label="Search tasks and bots"
          autoComplete="off"
          spellCheck={false}
        />
      </InputGroup>
      <TaskAndBotBoxes
        environment={props.environment}
        typed={typed}
        query={query}
        onTop={onTop}
        picked={props.picked}
        onPress={props.onPress}
      />
    </>
  );
}

/**
 * The environment's tasks, each with its bots under it, that this person can
 * open and whose name holds what is searched, a page at a time as the list is
 * scrolled; with nothing searched, the tasks of `onTop` before the others.
 * Until what is typed is answered, the rows of the search before stay in sight
 * and cannot be used. The search answers the environment's own row too, which
 * is not a box here.
 */
function TaskAndBotBoxes(props: {
  readonly environment: SkillsPickEnvironment;
  /** What the search box holds, which `query` follows once typing pauses. */
  readonly typed: string;
  readonly query: string;
  readonly onTop: readonly TaskOrBotPlace[];
  readonly picked: readonly TaskOrBotPlace[];
  readonly onPress: (place: TaskOrBotPlace) => void;
}): ReactNode {
  const { environment } = props;
  const list = useSkillPlacesQuery({
    query: props.query,
    kind: "all",
    environmentId: environment.environmentId,
    taskId: null,
  });
  // `onTop` waits for the first page, whose bots go under its tasks and would
  // push its later rows down.
  if (list.isPending) return <Loading />;
  /** The search whose rows these are. */
  const query = list.data?.pages[0].query ?? props.query;
  const waits = query !== props.typed;
  const onTop = query === "" ? props.onTop : [];
  const keysOnTop = new Set(onTop.map(taskOrBotKey));
  const found = (list.data?.pages ?? [])
    .flatMap((page) => page.rows)
    .flatMap((row) => taskOrBotOf(row) ?? [])
    .filter((place) => !keysOnTop.has(taskOrBotKey(place)));
  const tasks = placesByTask([...onTop, ...found]);
  if (list.isSuccess && tasks.length === 0) {
    // The search before had no rows to keep, and says nothing of this one.
    if (list.isPlaceholderData) return <Loading />;
    return (
      <p role="status" className="px-2 text-muted-foreground">
        {query === "" ? "No tasks or bots" : "No matches"}
      </p>
    );
  }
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
        className="flex max-h-56 min-h-24 flex-col gap-px overflow-y-auto"
      >
        {tasks.map(({ under, places }) => (
          <ul
            key={places[0].taskId}
            aria-label={under ?? placeValue(environment, places[0]).label}
            className="flex flex-col gap-px"
          >
            {under === null ? null : (
              <li className="flex h-8 items-center gap-2.5 px-2 text-ui-xs text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">{under}</span>
                {/* Why its bots are locked, where a search leaves the task out. */}
                {props.picked.some((task) => isTaskOf(task, places[0])) ? (
                  <span className="shrink-0">{WHOLE_TASK}</span>
                ) : null}
              </li>
            )}
            {places.map((place) => (
              <PlaceBox
                key={taskOrBotKey(place)}
                environment={environment}
                place={place}
                picked={props.picked}
                onPress={props.onPress}
              />
            ))}
          </ul>
        ))}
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
  if (list.isFetchingNextPage) return <Loading />;
  if (list.isLoadingError)
    return <LoadFailed onRetry={() => void list.refetch()} />;
  return list.isFetchNextPageError ? (
    <LoadFailed onRetry={() => void list.fetchNextPage()} />
  ) : null;
}

/**
 * A task or bot to tick. A bot of a ticked task has the skill through it, and
 * what this person cannot open keeps it, so both are ticked and locked.
 */
function PlaceBox(props: {
  readonly environment: SkillsPickEnvironment;
  readonly place: TaskOrBotPlace;
  readonly picked: readonly TaskOrBotPlace[];
  readonly onPress: (place: TaskOrBotPlace) => void;
}): ReactNode {
  const { environment, place, picked } = props;
  const { label } = placeValue(environment, place);
  const hidden = !isOpenable(place);
  const ticked = hidden || reaches(picked, place);
  const locked = hidden || picked.some((task) => isTaskOf(task, place));
  return (
    <li>
      <label
        className={cn(
          "flex h-8 min-w-0 items-center gap-2.5 rounded-md pe-2",
          place.kind === "bot" ? "ps-8" : "ps-2",
          locked
            ? "text-muted-foreground"
            : "cursor-pointer hover:bg-foreground/5",
        )}
      >
        <Checkbox
          aria-label={label}
          disabled={locked}
          checked={ticked}
          onCheckedChange={() => props.onPress(place)}
        />
        <PlaceMark environment={environment} place={place} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {hidden || (ticked && place.kind === "factory") ? (
          <span className="shrink-0 text-ui-xs text-muted-foreground">
            {hidden ? "You can't open it" : WHOLE_TASK}
          </span>
        ) : null}
      </label>
    </li>
  );
}

function PlaceMark(props: {
  readonly environment: SkillsPickEnvironment;
  readonly place: TaskOrBotPlace;
}): ReactNode {
  const { mark } = placeValue(props.environment, props.place);
  return mark === null ? null : <SkillValueMark mark={mark} />;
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

import { useRef, useState, type ReactNode, type RefObject } from "react";
import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import {
  Bot,
  Check,
  ChevronDown,
  Layers,
  Search,
  User,
  Users,
  X,
} from "lucide-react";
import { UnreadCountBadge } from "@/components/notifications/unread-count-badge";
import {
  SettingsSegmentedControl,
  type SettingsSegmentedOption,
} from "@/components/settings/controls/settings-segmented-control";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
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
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  useSkillPlacesQuery,
  type SkillPlacesPages,
} from "@/hooks/skill-store/use-skill-places-query";
import { useSkillsWaitingCounts } from "@/hooks/skill-store/use-skills-waiting-counts";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { useIsTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import {
  skillsPickKey,
  skillsPickName,
  type SkillPlacesKind,
  type SkillsPick,
} from "@/lib/skill-store/skills-pick";

/** Each search goes to the server, so typing sends one once the person pauses. */
const SEARCH_DEBOUNCE_MS = 200;

/** About a row: the next page is asked for before the list runs out. */
const NEXT_PAGE_MARGIN_PX = 36;

const KIND_FILTERS: readonly SettingsSegmentedOption<SkillPlacesKind>[] = [
  { value: "all", label: "All" },
  { value: "environments", label: "Environments" },
  { value: "tasks", label: "Tasks" },
  { value: "bots", label: "Bots" },
];

/**
 * A kind with nothing in it, before anything is typed: "Clear search and
 * filters" could only undo the kind just chosen, so the list says there are
 * none yet instead of "No matches". Environments always holds the person's
 * own, so it is never empty.
 */
const NOTHING_OF_KIND_YET: Readonly<Partial<Record<SkillPlacesKind, string>>> =
  {
    tasks: "No tasks yet.",
    bots: "No bots yet.",
  };

/**
 * What the Skills page shows skills for within the active environment, and the
 * picker that changes it. All, Tasks and Bots search inside that environment.
 * Environments lists every environment: scoping that kind to the active one
 * would leave only that row.
 */
export function SkillsPicker(props: {
  readonly pick: SkillsPick;
  readonly onPick: (pick: SkillsPick) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  // Each opening is a fresh panel, even one made while the last is still
  // closing: nothing typed, All chosen, a new read.
  const [openings, setOpenings] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [dialogContainer, setDialogContainer] = useState<HTMLElement | null>(
    null,
  );
  const searchField = useRef<HTMLInputElement>(null);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setDialogContainer(
            triggerRef.current?.closest<HTMLElement>(
              '[data-slot="dialog-content"]',
            ) ?? null,
          );
          setOpenings((count) => count + 1);
        }
        setOpen(next);
      }}
    >
      {/* The page lays its parts out in a column, which would stretch the
          button into a bar: it keeps to its name, at the left, and a long
          name truncates at the page's width. */}
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          className="max-w-full min-w-0 self-start"
        >
          <PickedPlace pick={props.pick} />
          <ChevronDown
            aria-hidden
            data-icon="inline-end"
            className="text-muted-foreground"
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Show skills for"
        container={dialogContainer ?? undefined}
        collisionBoundary={dialogContainer ?? undefined}
        className="w-[min(90vw,28rem)]"
        // The picker opens to be searched. On a touch screen the keyboard
        // would cover the list instead, so focus stays where Radix puts it.
        onOpenAutoFocus={(event) => {
          if (isCoarsePointer()) return;
          event.preventDefault();
          searchField.current?.focus();
        }}
      >
        <SkillsPickerPanel
          key={openings}
          pick={props.pick}
          searchField={searchField}
          onClose={() => setOpen(false)}
          onPick={(pick) => {
            setOpen(false);
            props.onPick(pick);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * Mounted while the picker is open or closing, and afresh for each opening,
 * so each starts with nothing typed and All chosen, and nothing is read once
 * it has closed.
 */
function SkillsPickerPanel({
  pick,
  searchField,
  onClose,
  onPick,
}: {
  readonly pick: SkillsPick;
  readonly searchField: RefObject<HTMLInputElement | null>;
  readonly onClose: () => void;
  readonly onPick: (pick: SkillsPick) => void;
}): ReactNode {
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<SkillPlacesKind>("all");
  const query = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const places = useSkillPlacesQuery({
    query,
    kind,
    // Environments is every environment. The other kinds stay in this one.
    environmentId:
      kind === "environments" ? null : pick.environment.environmentId,
    taskId: null,
  });
  return (
    <>
      <div className="flex items-center gap-2">
        <PopoverTitle className="ms-2 min-w-0 flex-1">
          Show skills for
        </PopoverTitle>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Close"
          onClick={onClose}
        >
          <X aria-hidden />
        </Button>
      </div>
      <InputGroup variant="search">
        <InputGroupAddon align="inline-start">
          <Search className="size-3.5" aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          ref={searchField}
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search tasks and bots"
          aria-label="Search tasks and bots"
          autoComplete="off"
          spellCheck={false}
        />
      </InputGroup>
      <SettingsSegmentedControl
        value={kind}
        options={KIND_FILTERS}
        onChange={setKind}
        ariaLabel="Kind"
        disabled={false}
        fill
      />
      <PlaceList
        places={places}
        query={query}
        kind={kind}
        pick={pick}
        onPick={onPick}
        onClear={() => {
          setSearch("");
          setKind("all");
          // The pressed button leaves with the empty list; the search keeps
          // the keyboard in the picker.
          searchField.current?.focus();
        }}
      />
    </>
  );
}

function PlaceList(props: {
  readonly places: UseInfiniteQueryResult<SkillPlacesPages>;
  /** The search the list was asked for, after its debounce. */
  readonly query: string;
  readonly kind: SkillPlacesKind;
  readonly pick: SkillsPick;
  readonly onPick: (pick: SkillsPick) => void;
  readonly onClear: () => void;
}): ReactNode {
  const { places } = props;
  const waitingCounts = useSkillsWaitingCounts();
  if (places.data === undefined) {
    if (places.isError)
      return <LoadFailed onRetry={() => void places.refetch()} />;
    return <Loading />;
  }
  const rows = places.data.pages.flatMap((page) => page.rows);
  const nothingYet =
    props.query === "" ? NOTHING_OF_KIND_YET[props.kind] : undefined;
  if (rows.length === 0 && nothingYet !== undefined)
    return (
      <p role="status" className="py-4 text-center text-muted-foreground">
        {nothingYet}
      </p>
    );
  if (rows.length === 0)
    return (
      <div className="flex flex-col items-center gap-2.5 py-4">
        <p role="status" className="text-muted-foreground">
          No matches
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onClear}
        >
          Clear search and filters
        </Button>
      </div>
    );
  const pickedKey = skillsPickKey(props.pick);
  return (
    <div
      onScroll={(event) => {
        // A failed page waits for its Retry rather than being asked again
        // on every scroll.
        if (!places.hasNextPage || places.isFetchNextPageError) return;
        const list = event.currentTarget;
        const left = list.scrollHeight - list.clientHeight - list.scrollTop;
        if (left <= NEXT_PAGE_MARGIN_PX)
          void places.fetchNextPage({ cancelRefetch: false });
      }}
      className="max-h-72 min-h-0 overflow-y-auto overscroll-contain"
    >
      <ul className="flex flex-col gap-px">
        {rows.map((row) => (
          <li key={skillsPickKey(row)}>
            <PlaceRow
              row={row}
              picked={skillsPickKey(row) === pickedKey}
              waiting={
                row.kind === "environment"
                  ? (waitingCounts.get(row.environment.environmentId) ?? 0)
                  : 0
              }
              onPick={() => props.onPick(row)}
            />
          </li>
        ))}
      </ul>
      {places.isFetchingNextPage ? <Loading /> : null}
      {places.isFetchNextPageError ? (
        <LoadFailed onRetry={() => void places.fetchNextPage()} />
      ) : null}
    </div>
  );
}

function PlaceRow(props: {
  readonly row: SkillsPick;
  readonly picked: boolean;
  /** Changes waiting for the viewer to decide; only an environment has any. */
  readonly waiting: number;
  readonly onPick: () => void;
}): ReactNode {
  const { row } = props;
  return (
    <button
      type="button"
      aria-current={props.picked || undefined}
      onClick={props.onPick}
      className="flex h-9 w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-left outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
    >
      {row.kind === "bot" ? (
        <BotMascot chatId={row.chatId} appearance={row.appearance} />
      ) : (
        <PickIcon pick={row} />
      )}
      {row.kind === "bot" && row.taskName !== null ? (
        <BotPlaceLine
          name={row.name}
          taskName={row.taskName}
          environmentName={row.environment.name}
        />
      ) : (
        <>
          <span className="min-w-0 flex-1 truncate">{skillsPickName(row)}</span>
          {row.kind === "environment" ? (
            <WaitingCount count={props.waiting} />
          ) : (
            <span className="max-w-[40%] min-w-0 truncate text-ui-xs text-muted-foreground">
              {row.environment.name}
            </span>
          )}
        </>
      )}
      {props.picked ? <Check aria-hidden className="size-4 shrink-0" /> : null}
    </button>
  );
}

/**
 * What the button says of the current pick. A bot is drawn as its row draws
 * it, with its task where that is known, so two bots of one name stay told
 * apart once one is picked.
 */
function PickedPlace(props: { readonly pick: SkillsPick }): ReactNode {
  const { pick } = props;
  if (pick.kind === "bot")
    return (
      <>
        <BotMascot chatId={pick.chatId} appearance={pick.appearance} />
        {pick.taskName === null ? (
          <>
            <span className="truncate">{pick.name}</span>
            <PickEnvironment name={pick.environment.name} />
          </>
        ) : (
          <span className="flex min-w-0">
            <BotPlaceLine
              name={pick.name}
              taskName={pick.taskName}
              environmentName={pick.environment.name}
            />
          </span>
        )}
      </>
    );
  return (
    <>
      <PickIcon pick={pick} />
      <span className="truncate">{skillsPickName(pick)}</span>
      {pick.kind === "environment" ? null : (
        <PickEnvironment name={pick.environment.name} />
      )}
    </>
  );
}

function PickEnvironment(props: { readonly name: string }): ReactNode {
  return (
    <span className="truncate font-normal text-muted-foreground">
      {props.name}
    </span>
  );
}

/**
 * A bot's name, then "<task> · <environment>" at the right, so two bots of one
 * name in different tasks are told apart. The environment is the same for
 * every bot of a team, so it gives way first, down to a 2rem sliver. The
 * task's name is cut next, down to a sliver that keeps its ellipsis and its
 * tooltip to hover, and the bot's name last.
 */
function BotPlaceLine(props: {
  readonly name: string;
  readonly taskName: string;
  readonly environmentName: string;
}): ReactNode {
  const { ref, isTruncated } = useIsTextTruncated<HTMLSpanElement>(
    props.taskName,
  );
  return (
    <span className="flex min-w-0 flex-1 items-center">
      {/* Takes any room left over, so the task sits against its environment. */}
      <span className="grid min-w-0 grow grid-cols-[minmax(0,max-content)_minmax(2rem,1fr)] items-center">
        <span className="truncate pe-2.5">{props.name}</span>
        <TooltipWrapper
          label={isTruncated ? props.taskName : null}
          side="top"
          sideOffset={undefined}
          align="end"
        >
          <span
            ref={ref}
            className="truncate text-right text-ui-xs font-normal text-muted-foreground"
          >
            {props.taskName}
          </span>
        </TooltipWrapper>
      </span>
      {/* Shrinks so much faster than the name and task that it reaches its
          sliver before they lose a fraction of a pixel to an ellipsis. */}
      <span className="min-w-8 shrink-1000000 truncate text-ui-xs font-normal text-muted-foreground">
        &nbsp;·&nbsp;{props.environmentName}
      </span>
    </span>
  );
}

function WaitingCount(props: { readonly count: number }): ReactNode {
  if (props.count === 0) return null;
  return (
    <TooltipWrapper
      label="Changes waiting for you to decide."
      side="top"
      sideOffset={undefined}
      align="end"
    >
      <span className="inline-flex shrink-0">
        <UnreadCountBadge
          count={props.count}
          size="sm"
          testId="skills-picker-waiting-count"
          corner={null}
          noun="waiting"
        />
      </span>
    </TooltipWrapper>
  );
}

/** The icons the task list gives Personal and a team, and the app's task and bot icons. */
export function PickIcon(props: { readonly pick: SkillsPick }): ReactNode {
  const className = "size-4 shrink-0 text-muted-foreground";
  if (props.pick.kind === "task")
    return <Layers aria-hidden className={className} />;
  if (props.pick.kind === "bot")
    return <Bot aria-hidden className={className} />;
  return props.pick.environment.personal ? (
    <User aria-hidden className={className} />
  ) : (
    <Users aria-hidden className={className} />
  );
}

export function Loading(): ReactNode {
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

export function LoadFailed(props: { readonly onRetry: () => void }): ReactNode {
  return (
    <div className="px-2 py-2">
      <TeamReadFailed message="Couldn't load." onRetry={props.onRetry} />
    </div>
  );
}

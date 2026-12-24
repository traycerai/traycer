import { useId, useState, type ReactNode, type RefObject } from "react";
import {
  Bot,
  ChevronDown,
  Globe,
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
import { useSkillPlacesQuery } from "@/hooks/skill-store/use-skill-places-query";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import {
  consequenceLine,
  isTicked,
  openablePart,
  placesOf,
  taskOrBotOf,
  tick,
  type AppliesTo,
  type AppliesToBox,
} from "@/lib/skill-store/skill-applies-to";
import { reachWords } from "@/lib/skill-store/skill-store-words";
import {
  skillsPickKey,
  skillsPickName,
  type SkillsPickEnvironment,
} from "@/lib/skill-store/skills-pick";
import { InfoTip } from "./info-tip";
import { unavailableAria } from "./unavailable-aria";

/** Each search goes to the server, so typing sends one once the person pauses. */
const SEARCH_DEBOUNCE_MS = 200;

/** About a row: the next page is asked for before the list runs out. */
const NEXT_PAGE_MARGIN_PX = 36;

/**
 * "Applies to" as a button with its words, opening the panel that changes
 * it: in an opened skill's header, after "Applies to" in muted words, and as
 * a field of Add skill, named by the field's label. The caller holds whether
 * it is open. The panel starts from `appliesTo`. `appliesNow` is where the
 * skill applies now, from which the panel says who loses it; null for a
 * skill not added yet, which nobody has. `trigger` names the button, where a
 * question asked after the panel closes returns the keyboard. `unavailable`,
 * in place of `disabled`, draws the button off and says why
 * (`unavailableAria`): it stays focusable so the tooltip shows, and opens
 * nothing.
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
  return (
    <span className="flex max-w-full min-w-0 items-center gap-1.5">
      <Popover
        open={props.unavailable === null && props.open}
        onOpenChange={(open) => {
          if (!open || props.unavailable === null) props.onOpenChange(open);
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
              disabled={props.unavailable === null && props.disabled}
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
                  Applies to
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
          aria-label="Applies to"
          className="w-[min(90vw,22.5rem)]"
        >
          <AppliesToPanel
            environment={props.environment}
            start={props.appliesTo}
            appliesNow={props.appliesNow}
            disabled={props.disabled || props.unavailable !== null}
            onCancel={() => props.onOpenChange(false)}
            onApply={props.onApply}
          />
        </PopoverContent>
      </Popover>
      {props.pending ? <MutedAgentSpinner /> : null}
    </span>
  );
}

/** "Applies to" of a skill not added yet, in Add skill, beside its name `labelledBy`. */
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
 * The boxes start from the tasks and bots this person can open; the rest
 * have no box and keep the skill whatever is applied.
 */
function AppliesToPanel(props: {
  readonly environment: SkillsPickEnvironment;
  readonly start: AppliesTo;
  readonly appliesNow: AppliesTo | null;
  readonly disabled: boolean;
  readonly onCancel: () => void;
  readonly onApply: (appliesTo: AppliesTo) => void;
}): ReactNode {
  const { environment } = props;
  const [selection, setSelection] = useState<AppliesTo | null>(() =>
    openablePart(props.start),
  );
  const [search, setSearch] = useState("");
  const query = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const line =
    selection === null || props.appliesNow === null
      ? null
      : consequenceLine(props.appliesNow, selection, environment.name);
  const onTick = (box: AppliesToBox, ticked: boolean): void =>
    setSelection((current) => tick(current, box, ticked));
  return (
    <>
      <PopoverTitle className="ms-2">Applies to</PopoverTitle>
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
            icon={Globe}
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
        environmentId={environment.environmentId}
        query={query}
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
          disabled={selection === null || props.disabled}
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

/** "All of …" or Everywhere: a box, its words, and an information mark saying who gets the skill. */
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
 * The environment's tasks and bots this person can open, whose name holds
 * what is searched, a page at a time as the list is scrolled. The search
 * answers the environment's own row too, which is not a box here.
 */
function TaskAndBotBoxes(props: {
  readonly environmentId: string;
  readonly query: string;
  readonly selection: AppliesTo | null;
  readonly onTick: (box: AppliesToBox, ticked: boolean) => void;
}): ReactNode {
  const places = useSkillPlacesQuery({
    query: props.query,
    kind: "all",
    environmentId: props.environmentId,
    taskId: null,
  });
  if (places.data === undefined)
    return places.isError ? (
      <LoadFailed onRetry={() => void places.refetch()} />
    ) : (
      <Loading />
    );
  const boxes = places.data.pages
    .flatMap((page) => page.rows)
    .flatMap((row) => {
      const place = taskOrBotOf(row);
      return place === null ? [] : [{ row, place }];
    });
  if (boxes.length === 0)
    return props.query === "" ? null : (
      <p role="status" className="px-2 text-muted-foreground">
        No matches
      </p>
    );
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
      className="max-h-60 min-h-0 overflow-y-auto overscroll-contain"
    >
      <ul className="flex flex-col gap-px">
        {boxes.map(({ row, place }) => (
          <li key={skillsPickKey(row)}>
            <label className="flex h-9 min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 hover:bg-foreground/5">
              <Checkbox
                checked={isTicked(props.selection, place)}
                onCheckedChange={(checked) =>
                  props.onTick(place, checked === true)
                }
              />
              <PlaceIcon kind={place.kind} />
              <span className="min-w-0 flex-1 truncate">
                {skillsPickName(row)}
              </span>
            </label>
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

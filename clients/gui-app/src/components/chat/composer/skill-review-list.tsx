import {
  lazy,
  Suspense,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronRight, Search, Sparkles } from "lucide-react";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { RowAge } from "@/components/settings/skill-store/row-age";
import { READ_CHANGE_FAILED } from "@/components/settings/skill-store/skill-dialog-words";
import { WaitingAuthors } from "@/components/settings/skill-store/waiting-authors";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Checkbox } from "@/components/ui/checkbox";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { useSkillListQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { cn } from "@/lib/utils";
import {
  attachedSkillMatches,
  counted,
  type AttachedSkill,
} from "./attached-skills";

/** Apart, so that a message box does not load what draws a comparison. */
const WaitingChangesInPlace = lazy(() =>
  import("@/components/settings/skill-store/waiting-change-in-place").then(
    (module) => ({ default: module.WaitingChangesInPlace }),
  ),
);

const SEARCH = "Search these skills";

/**
 * The skills attached to a message: each can be left out or put back, and
 * opened to see what would change. Mounting it reads their environment's list
 * again.
 */
export function SkillReviewList(props: {
  readonly environmentId: string;
  readonly skills: readonly AttachedSkill[];
  readonly disabled: boolean;
  readonly onSelect: (skillId: string, selected: boolean) => void;
}): ReactNode {
  const { environmentId, skills } = props;
  const list = useSkillListQuery(environmentId);
  const [search, setSearch] = useState("");
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const selected = skills.filter((skill) => skill.selected);
  const changes = selected.reduce((sum, skill) => sum + skill.changes, 0);
  const shown = skills.filter((skill) => attachedSkillMatches(skill, search));
  const toggle = (skillId: string): void => {
    const next = new Set(opened);
    if (!next.delete(skillId)) next.add(skillId);
    setOpened(next);
  };
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b border-border/60 px-3 py-2">
        <InputGroup className="h-8 min-w-0 flex-1">
          <InputGroupAddon align="inline-start">
            <Search className="size-3.5" aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={SEARCH}
            aria-label={SEARCH}
            autoComplete="off"
            spellCheck={false}
          />
        </InputGroup>
        <span
          role="status"
          className="shrink-0 text-ui-xs text-muted-foreground tabular-nums"
        >
          <span className="font-medium text-foreground">{selected.length}</span>{" "}
          selected
        </span>
      </div>
      {shown.length === 0 ? (
        <p role="status" className="flex-1 px-3 py-2.5 text-muted-foreground">
          Nothing matches.
        </p>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
          {shown.map((skill) => (
            <SkillRow
              key={skill.skillId}
              skill={skill}
              // Only one is left, which stays: the card's own × takes them all.
              fixed={
                props.disabled || (skill.selected && selected.length === 1)
              }
              opened={opened.has(skill.skillId)}
              onSelect={() => props.onSelect(skill.skillId, !skill.selected)}
              onToggle={() => toggle(skill.skillId)}
            >
              <OpenedChange
                environmentId={environmentId}
                skill={skill}
                failed={list.isError || list.data === null}
                onRetry={() => void list.refetch()}
              />
            </SkillRow>
          ))}
        </ul>
      )}
      <p className="flex shrink-0 items-center gap-2 border-t border-border/60 px-3 py-2 text-ui-xs text-muted-foreground">
        <Sparkles className="size-3.5 shrink-0" aria-hidden />
        <span>
          Send asks an agent to go through {counted(changes, "change")}. You
          approve or decline later.
        </span>
      </p>
    </div>
  );
}

/** The columns of a row, but for its tick. Narrow, it takes two lines, as Needs approval's do. */
const ROW =
  "grid min-h-10 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_2rem_1rem] items-center gap-x-3 gap-y-0.5 py-1.5 pe-3 text-left @xl:grid-cols-[minmax(0,1.5fr)_minmax(0,0.8fr)_minmax(0,1.1fr)_2rem_1rem]";
/** The second of the two lines. */
const UNDER_NAME =
  "col-span-2 col-start-1 row-start-2 flex min-w-0 items-center gap-x-3 text-ui-xs text-muted-foreground @xl:contents";
const WHAT = "shrink-0 @xl:col-start-2 @xl:row-start-1";

function SkillRow(props: {
  readonly skill: AttachedSkill;
  /** Its tick cannot be changed. */
  readonly fixed: boolean;
  readonly opened: boolean;
  readonly onSelect: () => void;
  readonly onToggle: () => void;
  /** What opens under it. */
  readonly children: ReactNode;
}): ReactNode {
  const { skill } = props;
  const { name, standing } = skill;
  const settled = standing.kind === "settled";
  const opened = props.opened && !settled;
  const row = useRef<HTMLLIElement>(null);
  const line = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const under = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (under.current === null || toggle.current === null) return undefined;
    return returnKeyboard(under.current, toggle.current);
  }, [opened]);
  useLayoutEffect(() => {
    const list = row.current?.parentElement ?? null;
    if (!opened || row.current === null || list === null) return undefined;
    const under = line.current?.getBoundingClientRect().bottom ?? 0;
    if (list.getBoundingClientRect().bottom - under >= ENOUGH_TO_SEE_PX)
      return undefined;
    return keepInViewUntilUsed(row.current, list);
  }, [opened]);
  return (
    <li ref={row} className="border-t border-border/60 first:border-t-0">
      <div
        ref={line}
        className={cn(
          "flex items-center gap-3 ps-3",
          !settled && "hover:bg-foreground/5",
          // The way to fold a long change in again stays in view over it.
          opened && "sticky top-0 z-10 bg-popover hover:bg-popover",
        )}
      >
        <Checkbox
          checked={skill.selected}
          disabled={props.fixed || settled}
          aria-label={name}
          className="mt-2 self-start @xl:mt-0 @xl:self-center"
          onCheckedChange={props.onSelect}
        />
        {settled ? (
          <div className={cn(ROW, "text-muted-foreground opacity-60")}>
            <span className="truncate font-medium">{name}</span>
            <span className={UNDER_NAME}>
              <span className={cn(WHAT, "@xl:col-span-2")}>
                No longer waiting
              </span>
            </span>
          </div>
        ) : (
          <button
            ref={toggle}
            type="button"
            aria-expanded={opened}
            className={cn(
              ROW,
              "outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
            )}
            onClick={props.onToggle}
          >
            <span className="truncate font-medium">{name}</span>
            <span className={UNDER_NAME}>
              <span className={WHAT}>{skill.waits}</span>
              <span className="flex min-w-0 @xl:col-start-3 @xl:row-start-1">
                {standing.kind === "waiting" ? (
                  <WaitingAuthors changes={standing.changes} />
                ) : null}
              </span>
            </span>
            <span className="col-start-2 row-start-1 text-end text-ui-xs whitespace-nowrap text-muted-foreground tabular-nums @xl:col-start-4">
              {standing.kind === "waiting" ? (
                <RowAge at={standing.changes[0].at} />
              ) : null}
            </span>
            <ChevronRight
              aria-hidden
              className={cn(
                "col-start-3 row-start-1 size-3.5 text-muted-foreground transition-transform @xl:col-start-5",
                opened && "rotate-90",
              )}
            />
          </button>
        )}
      </div>
      {opened ? (
        <div ref={under} className="px-3 pb-3 @xl:ps-10">
          {props.children}
        </div>
      ) : null}
    </li>
  );
}

/** With this much of its change in view, an opened row stays where it was pressed. */
const ENOUGH_TO_SEE_PX = 96;

/**
 * Scrolls `list` after what `row` opens, which arrives in steps, until the
 * person does something in the list themselves.
 */
function keepInViewUntilUsed(row: HTMLElement, list: HTMLElement): () => void {
  const observer = new ResizeObserver(() => {
    row.scrollIntoView({ block: "nearest" });
  });
  observer.observe(row);
  const used = new AbortController();
  const stop = (): void => {
    observer.disconnect();
    used.abort();
  };
  for (const act of ["wheel", "touchmove", "pointerdown", "keydown"])
    list.addEventListener(act, stop, { signal: used.signal, passive: true });
  return stop;
}

/**
 * Gives the keyboard to `toggle` when what has it `under` the row goes away, as
 * Retry does once it is pressed. The browser would leave it on nothing.
 */
function returnKeyboard(under: HTMLElement, toggle: HTMLElement): () => void {
  let last: Element | null = null;
  const listening = new AbortController();
  under.addEventListener(
    "focusin",
    ({ target }) => {
      last = target instanceof Element ? target : null;
    },
    { signal: listening.signal },
  );
  const observer = new MutationObserver(() => {
    if (last === null || last.isConnected) return;
    last = null;
    if (document.activeElement === document.body)
      toggle.focus({ preventScroll: true });
  });
  observer.observe(under, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    listening.abort();
  };
}

function OpenedChange(props: {
  readonly environmentId: string;
  readonly skill: AttachedSkill;
  /** The list cannot be read, and with it which change to show. */
  readonly failed: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  const { standing } = props.skill;
  if (standing.kind !== "waiting")
    return props.failed ? (
      <TeamReadFailed message={READ_CHANGE_FAILED} onRetry={props.onRetry} />
    ) : (
      <MutedAgentSpinner />
    );
  const { skill, changes } = standing;
  return (
    <Suspense fallback={<MutedAgentSpinner />}>
      <div className="flex min-w-0 flex-col gap-2">
        <WaitingChangesInPlace
          environmentId={props.environmentId}
          skill={skill}
          changes={changes}
        />
        {changes.length > 1 ? (
          <p className="text-ui-xs text-muted-foreground">
            The agent goes through{" "}
            {changes.length === 2 ? "both" : `all ${String(changes.length)}`}.
            You choose one.
          </p>
        ) : null}
      </div>
    </Suspense>
  );
}

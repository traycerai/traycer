/**
 * The Home tab's surface: every task with something happening in it, whatever
 * wants the user first.
 *
 * ONE reading, and that is the decision this page most recently made. It used
 * to offer two - a flat list of everything, and the same activity grouped under
 * its tasks - behind an in-page switch. The flat one asked the reader to hold
 * four sections and a task column in their head, so it went, and with it the
 * separate prompt list: a task waiting on an approval appeared twice, once as a
 * prompt and once as a task, in two vocabularies with two counts. Now a task
 * appears once, in the section that says whether it is waiting on the user, and
 * everything under it hangs off the chat it belongs to.
 *
 * Sections are omitted when they hold nothing rather than rendered empty, so
 * the page shrinks to what is true right now, and the empty state only appears
 * when both are empty. Ordering is the model's - this file renders, it does not
 * sort.
 *
 * Live updates arrive as new model values on the same mounted tree: rows carry
 * stable keys (a prompt's feed id, a task's epic id, a background job's key),
 * so a store change repaints rows instead of remounting them, and every ticking
 * label - a prompt's age on the app's shared 60s clock, a running job's
 * elapsed on its own 1s tick - subscribes inside its own leaf rather than
 * holding a timer here.
 */
import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import {
  HomeFocusPromptRow,
  type HomeFocusRowActions,
} from "@/components/home-focus/home-focus-rows";
import {
  HomeFocusTaskGroups,
  type HomeFocusTaskDisclosure,
} from "@/components/home-focus/home-focus-task-groups";
import { useFocusActions } from "@/hooks/home-focus/use-focus-actions";
import { useFocusModel } from "@/hooks/home-focus/use-focus-model";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import {
  selectTaskGroups,
  selectTaskSections,
  type FocusTaskGroup,
} from "@/lib/home-focus/focus-task-groups";
import {
  focusPromptHostId,
  groupRowsByHost,
  resolveFocusHostId,
  splitTaskGroupByHost,
  type FocusTaskGroupHostSlice,
} from "@/lib/home-focus/focus-host-groups";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  useHomeHostGroups,
  type HomeHostGrouping,
} from "@/hooks/home-focus/use-home-host-groups";
import { HomeHostGroupedContext } from "@/components/home-focus/home-host-grouped-context";
import { HomeGettingStartedSection } from "@/components/home-focus/home-getting-started-section";
import { navigateToTabIntent } from "@/lib/tab-navigation";
import {
  useAuthStore,
  type AuthStatus,
  type CloudVerdictLoss,
} from "@/stores/auth/auth-store";
import { historyTabIntent } from "@/lib/tab-navigation/intents";
import type {
  FocusDegradedHost,
  FocusDegradedReason,
  FocusModel,
  FocusPromptRow,
} from "@/lib/home-focus/focus-model";

/**
 * The same window-local limit both sections carry, said the way a task list
 * needs it said.
 *
 * The heading covers every task, background or not, and the limit binds a PART
 * of each row - the `N bg` badge, the `N browsers` badge and the job and page
 * children - so the caption has to name what is bounded rather than appear to
 * bound the task list itself.
 */
const BACKGROUND_CAPTION = "Background shown for tasks open in this window";
/** Frozen so the Running and Waiting sections hand the same array identity every render
 * rather than a fresh one. */
const RUNNING_CAPTIONS: ReadonlyArray<string> = Object.freeze([
  BACKGROUND_CAPTION,
]);
const NOTIFICATIONS_LOCAL_CAPTION = "this host only";
// Deliberately does not name other hosts: `disconnected` is also what THIS
// client's own activity stream reports when it is closed, and then a section
// can be empty outright rather than merely partial.
const ACTIVITY_NOTICE = "Some activity may be missing";

const SECTION_IDS = {
  needsYou: "home-focus-needs-you",
  running: "home-focus-running",
  waiting: "home-focus-waiting",
} as const;

interface HomeSummarySegment {
  readonly id: string;
  readonly count: number;
  readonly label: string;
  /** Rows behind this segment, paired with the host each belongs to, so the
   * tooltip can break the number down without the visible line doing it. */
  readonly perHost: ReadonlyArray<{
    readonly hostId: string | null;
  }>;
}

/**
 * `Laptop 2 · remote-box 1`, for a segment's tooltip.
 *
 * The breakdown lives in the tooltip and NOT in the line, and that is the
 * decision rather than an omission: the summary's whole job is to be read in
 * one glance, and a line that named machines would stop being one. `null` when
 * the page is not grouped by host, where the breakdown would just restate the
 * count.
 */
function summaryHostBreakdown(
  segment: HomeSummarySegment,
  grouping: HomeHostGrouping,
): string | null {
  if (!grouping.enabled) return null;
  const counts = new Map<string, number>();
  for (const row of segment.perHost) {
    const hostId = resolveFocusHostId(row.hostId, grouping.activeHostId);
    counts.set(hostId, (counts.get(hostId) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  return groupRowsByHost(Array.from(counts.entries()), ([hostId]) => hostId, {
    activeHostId: grouping.activeHostId,
    registryOrder: grouping.registryOrder,
  })
    .flatMap((group) => group.rows)
    .map(([hostId, count]) => `${grouping.labelOf(hostId)} ${String(count)}`)
    .join(" · ");
}

/**
 * The whole page in one line, and the one line a user reads before deciding
 * whether to read the page.
 *
 * It names the sections the page draws and gives each the number its heading
 * does, so the two can never disagree. A zero segment is omitted rather than greyed - "0 running" is
 * a fact nobody came here for, and always-present segments would make the ones
 * that matter harder to find.
 *
 * Each segment is a real button that moves focus to its section rather than an
 * anchor that only scrolls: on a long Home the keyboard user is the one who
 * most needs to skip, and `scroll-mt-4` on the section keeps the heading clear
 * of the top edge when it lands.
 */
function HomeSummaryLine(props: {
  readonly sections: HomeSections;
  readonly grouping: HomeHostGrouping;
}): ReactNode {
  const { sections, grouping } = props;
  const segments: ReadonlyArray<HomeSummarySegment> = [
    {
      id: SECTION_IDS.needsYou,
      count: sectionCount(sections.needsYou),
      label: "need you",
      perHost: [
        ...sliceHosts(sections.needsYou.slices),
        ...sections.needsYou.prompts.map((row) => ({
          hostId: focusPromptHostId(row),
        })),
      ],
    },
    {
      id: SECTION_IDS.running,
      count: sectionCount(sections.running),
      label: "running",
      // A host that only holds the task's open pages runs nothing.
      perHost: sliceHosts(
        sections.running.slices.filter((slice) => !slice.runsElsewhere),
      ),
    },
    {
      id: SECTION_IDS.waiting,
      count: sectionCount(sections.waiting),
      label: "waiting",
      perHost: sliceHosts(sections.waiting.slices),
    },
  ].filter((segment) => segment.count > 0);
  // One section states its own count in its heading, just below.
  if (segments.length < 2) return null;
  return (
    <div
      aria-label="Summary"
      role="group"
      data-testid="home-focus-summary"
      className="flex flex-wrap items-center gap-x-1 gap-y-1 px-3 text-ui-xs text-muted-foreground"
    >
      {segments.map((segment, index) => (
        <span key={segment.id} className="flex items-center gap-1">
          {index === 0 ? null : (
            <span aria-hidden className="text-muted-foreground/60">
              ·
            </span>
          )}
          <TooltipWrapper
            label={summaryHostBreakdown(segment, grouping)}
            side="bottom"
            sideOffset={undefined}
            align={undefined}
          >
            <button
              type="button"
              onClick={() => focusSection(segment.id)}
              className="rounded-sm px-1 py-0.5 outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="home-focus-summary-segment"
              data-segment={segment.label}
              data-target={segment.id}
              data-hosts={summaryHostBreakdown(segment, grouping) ?? undefined}
            >
              {segment.count} {segment.label}
            </button>
          </TooltipWrapper>
        </span>
      ))}
    </div>
  );
}

function sliceHosts(
  slices: ReadonlyArray<FocusTaskGroupHostSlice>,
): ReadonlyArray<{ readonly hostId: string | null }> {
  return slices.map((slice) => ({ hostId: slice.hostId }));
}

/**
 * Moves the page to a section and puts focus on it.
 *
 * The section carries `tabIndex={-1}`, so focus lands on the region itself and
 * a screen reader reads its heading on arrival - which is the half a bare
 * scroll leaves out. `focus()` alone also scrolls, but not with the section's
 * own `scroll-mt`, so the explicit `scrollIntoView` runs first.
 */
function focusSection(id: string): void {
  const section = document.getElementById(id);
  if (section === null) return;
  section.scrollIntoView({ block: "start", behavior: "smooth" });
  section.focus({ preventScroll: true });
}

/**
 * One section's rows as the page will draw them: the task slices, plus the
 * prompt rows that belong to no task at all.
 */
interface HomeSection {
  readonly slices: ReadonlyArray<FocusTaskGroupHostSlice>;
  readonly prompts: ReadonlyArray<FocusPromptRow>;
}

interface HomeSections {
  readonly needsYou: HomeSection;
  readonly running: HomeSection;
  readonly waiting: HomeSection;
  /** Every task group on the page, before the host split - what decides whether
   * there is anything to draw at all. */
  readonly groups: ReadonlyArray<FocusTaskGroup>;
}

/** A section's own number, which is what its heading and its summary segment
 * both read: its tasks, each once however many hosts it is listed under, and
 * the prompts that belong to none. */
function sectionCount(section: HomeSection): number {
  const tasks = new Set(section.slices.map((slice) => slice.group.epicId));
  return tasks.size + section.prompts.length;
}

/** The React key AND the disclosure key for one machine's share of a task. Two
 * ids that cannot collide, joined on a byte neither can contain.
 *
 * Per HOST rather than per task, because a task worked from two machines is two
 * rows the reader opens independently - and safe as a disclosure key across a
 * section move, since prompts never open a host group of their own, so
 * answering a prompt cannot change which hosts a task is split across. */
function hostSliceKey(epicId: string, hostId: string): string {
  return [epicId, hostId].join("\u0000");
}

/**
 * Which task rows are open, held ABOVE the sections.
 *
 * It has to live here rather than in the row, and the reason is the section
 * split: answering a task's last prompt moves it from `Needs you` to `Running`,
 * which unmounts its `<li>` from one subtree and mounts a new one in another.
 * A key is only stable within one parent, so row-local state collapsed a task
 * the user had just opened, at the exact moment they had acted on it.
 *
 * EVERY TASK STARTS COLLAPSED, whatever the page holds. There used to be a
 * count-based default - three tasks or fewer opened themselves, latched on the
 * first frame that had any - and it went for two reasons. The user asked for
 * it ("I don't want expand auto"), and a default that depends on how many rows
 * happen to be running is a page whose shape changes for reasons the reader
 * cannot see: the same task reads one way on a quiet morning and another way
 * beside four others. The section headings already say how much is there, and
 * the twisty is one click.
 *
 * So there is one piece of state: the rows the user has touched this session.
 * It is pruned DURING render rather than from an effect, which is the supported
 * shape for state derived from props - React re-runs this component
 * immediately, before committing, so nothing paints twice, and the write is
 * idempotent, since the second pass finds nothing stale left.
 */
const NO_OVERRIDES: ReadonlyMap<string, boolean> = new Map();

function useTaskDisclosure(
  /** Every row key the page is about to draw. Anything else in `overrides` is a
   * task that has left the model, and its choice goes with it - so a task that
   * comes back comes back collapsed, which is the self-pruning the row-local
   * state gave for free. */
  liveKeys: ReadonlySet<string>,
): HomeFocusTaskDisclosure {
  const [overrides, setOverrides] =
    useState<ReadonlyMap<string, boolean>>(NO_OVERRIDES);
  if (hasStaleKey(overrides, liveKeys)) {
    setOverrides(
      new Map(Array.from(overrides).filter(([key]) => liveKeys.has(key))),
    );
  }
  return {
    isExpanded: (key) => overrides.get(key) ?? false,
    toggle: (key) => {
      setOverrides((previous) => {
        const next = new Map(previous);
        next.set(key, !(previous.get(key) ?? false));
        return next;
      });
    },
  };
}

function hasStaleKey(
  overrides: ReadonlyMap<string, boolean>,
  liveKeys: ReadonlySet<string>,
): boolean {
  for (const key of overrides.keys()) {
    if (!liveKeys.has(key)) return true;
  }
  return false;
}

/** Every task row key the page is drawing, across both sections. */
function liveSliceKeys(sections: HomeSections): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const section of [
    sections.needsYou,
    sections.running,
    sections.waiting,
  ]) {
    for (const slice of section.slices) {
      keys.add(hostSliceKey(slice.group.epicId, slice.hostId));
    }
  }
  return keys;
}

/**
 * Splits the model into its sections and their host slices, and files every
 * prompt no slice ended up carrying.
 *
 * That last part is the honest half. A prompt reaches a task group by `epicId`,
 * and three things can leave one unplaced: an approval whose payload carried no
 * epic id (they are optional on the wire), an epic with a pending prompt and no
 * running agent, warm chat or open page to make a group out of, and the host
 * split, which files a prompt under the machine it was RAISED on and drops it
 * from the slices of machines that did not raise it. The header bell counts
 * these same prompts, so a prompt the page cannot show is a bell reading `1`
 * over a page showing nothing. Listing what no slice took - computed FROM the slices rather
 * than from a second guess at the same rule - is what makes that impossible
 * instead of merely unlikely.
 */
function selectHomeSections(
  model: FocusModel,
  grouping: HomeHostGrouping,
): HomeSections {
  const groups = selectTaskGroups(model);
  const sections = selectTaskSections(groups);
  const splitOptions = {
    enabled: grouping.enabled,
    activeHostId: grouping.activeHostId,
  };
  const needsYouSlices = sections.needsYou.flatMap((group) =>
    splitTaskGroupByHost(group, splitOptions),
  );
  const runningSlices = sections.running.flatMap((group) =>
    splitTaskGroupByHost(group, splitOptions),
  );
  const waitingSlices = sections.waiting.flatMap((group) =>
    splitTaskGroupByHost(group, splitOptions),
  );
  const placed = new Set<string>();
  for (const slice of [...needsYouSlices, ...runningSlices, ...waitingSlices]) {
    for (const prompt of slice.group.prompts) placed.add(prompt.key);
  }
  return {
    needsYou: {
      slices: needsYouSlices,
      prompts: model.prompts.filter((prompt) => !placed.has(prompt.key)),
    },
    running: { slices: runningSlices, prompts: [] },
    waiting: { slices: waitingSlices, prompts: [] },
    groups,
  };
}

export function HomeFocusView(): ReactNode {
  const model = useFocusModel();
  const actions: HomeFocusRowActions = useFocusActions();
  const hostGrouping = useHomeHostGroups(model);
  const sections = useMemo(
    () => selectHomeSections(model, hostGrouping),
    [model, hostGrouping],
  );
  const liveKeys = useMemo(() => liveSliceKeys(sections), [sections]);
  // Above the empty branch, because it is above the SECTION split: a hook that
  // only ran while the page had rows would lose every open row the moment the
  // model briefly emptied.
  const disclosure = useTaskDisclosure(liveKeys);
  const empty =
    sections.groups.length === 0 && sections.needsYou.prompts.length === 0;
  return (
    // One landmark for the whole page - the inner groups are plain containers
    // with `h2` headings so a screen reader gets a heading outline rather than
    // two more regions to step through.
    <section
      aria-label="Home"
      data-testid="home-focus-view"
      className="h-full w-full overflow-y-auto"
    >
      {/* `pb-safe-bottom-gutter`, not `pb-6`: the page scrolls to its own end,
          so the last row has to clear the home indicator on a phone and still
          keep a real gutter on a desktop where every inset is zero. */}
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-2 px-4 pt-6 pb-safe-bottom-gutter">
        <HomeSummaryLine sections={sections} grouping={hostGrouping} />
        <ActivityCoverageNotice
          activity={model.coverage.activity}
          degradedHosts={model.coverage.degradedHosts}
          labelOf={hostGrouping.labelOf}
          attributedPerHost={degradedHostsAreVisible(
            model,
            hostGrouping,
            sections,
          )}
        />
        {empty ? null : (
          <HomeHostGroupedContext.Provider value={hostGrouping.enabled}>
            <HomeFocusSections
              model={model}
              sections={sections}
              actions={actions}
              grouping={hostGrouping}
              disclosure={disclosure}
            />
          </HomeHostGroupedContext.Provider>
        )}
        {/* Work first: with none, the setup cards are what there is to do. */}
        <HomeGettingStartedSection folded={!empty} />
        {empty ? <HomeFocusEmptyState /> : null}
      </div>
    </section>
  );
}

/**
 * The sections, in order. They share one disclosure store, owned above
 * them, because a task moving between them must not lose the row the user just
 * opened - see {@link useTaskDisclosure}.
 */
function HomeFocusSections(props: {
  readonly model: FocusModel;
  readonly sections: HomeSections;
  readonly actions: HomeFocusRowActions;
  readonly grouping: HomeHostGrouping;
  readonly disclosure: HomeFocusTaskDisclosure;
}): ReactNode {
  const { model, sections, actions, grouping, disclosure } = props;
  return (
    <>
      <HomeTaskSection
        title="Needs you"
        id={SECTION_IDS.needsYou}
        testId="home-focus-section-needs-you"
        section={sections.needsYou}
        // The feed's reach is stated HERE and nowhere else: it bounds which
        // tasks can be in this section at all, and the sections below it are not
        // built from notifications.
        captions={
          model.coverage.notifications === "local"
            ? [NOTIFICATIONS_LOCAL_CAPTION, BACKGROUND_CAPTION]
            : [BACKGROUND_CAPTION]
        }
        actions={actions}
        grouping={grouping}
        degradedHosts={model.coverage.degradedHosts}
        disclosure={disclosure}
      />
      <HomeTaskSection
        title="Running tasks"
        id={SECTION_IDS.running}
        testId="home-focus-section-running"
        section={sections.running}
        captions={RUNNING_CAPTIONS}
        actions={actions}
        grouping={grouping}
        degradedHosts={model.coverage.degradedHosts}
        disclosure={disclosure}
      />
      <HomeTaskSection
        title="Waiting tasks"
        id={SECTION_IDS.waiting}
        testId="home-focus-section-waiting"
        section={sections.waiting}
        captions={RUNNING_CAPTIONS}
        actions={actions}
        grouping={grouping}
        degradedHosts={model.coverage.degradedHosts}
        disclosure={disclosure}
      />
    </>
  );
}

/**
 * The machines this page draws a LABELLED host group for - which is exactly the
 * set that can carry a coverage notice, because `hostRowGroups` puts the notice
 * on a group's subheading and nowhere else.
 *
 * Read off the rendered slices rather than off the model, and that is the whole
 * point. Asking the model which hosts are "visible" answers a similar-sounding
 * question with a different set: a prompt's origin host counts as a visible
 * activity host there, but an UNPLACED prompt renders in the section's
 * unlabelled tail, which has no subheading and therefore no notice. A degraded
 * host present only as an orphan prompt then suppressed a banner that nothing
 * had replaced.
 */
function noticeBearingHostIds(sections: HomeSections): ReadonlySet<string> {
  const hostIds = new Set<string>();
  for (const section of [
    sections.needsYou,
    sections.running,
    sections.waiting,
  ]) {
    for (const slice of section.slices) hostIds.add(slice.hostId);
  }
  return hostIds;
}

/**
 * Whether every degraded host has a group on this page to carry its notice.
 *
 * The page-wide banner stands down only when something downstream is saying the
 * same thing in a better place. A degraded host with NO group has no subheading
 * and therefore no notice, so suppressing the banner for it would drop the
 * warning entirely - and that host is exactly the one whose rows are missing
 * BECAUSE its stream is degraded, which is the case the notice exists for.
 *
 * Derived from what renders, so the two can never come apart: the banner stands
 * down if and only if every degraded host has a subheading that is saying the
 * sentence instead.
 */
function degradedHostsAreVisible(
  model: FocusModel,
  grouping: HomeHostGrouping,
  sections: HomeSections,
): boolean {
  if (!grouping.enabled) return false;
  const degraded = model.coverage.degradedHosts;
  if (degraded.length === 0) return false;
  const visible = noticeBearingHostIds(sections);
  return degraded.every((host) => visible.has(host.hostId));
}

/**
 * Says the page may be incomplete, and only when it may be. `unknown` is not a
 * warning: it is what a client that has never heard from the activity plane
 * reports at startup, and a notice on every cold open would train the user to
 * ignore the one that matters.
 */
function ActivityCoverageNotice(props: {
  readonly activity: FocusModel["coverage"]["activity"];
  /**
   * True when the sections are naming their machines and at least one of them
   * is carrying this sentence already.
   *
   * The page-wide banner then stands down: saying "some activity may be
   * missing" over a page that says WHICH host it is missing from is strictly
   * less information in a louder place. It comes back the moment nothing
   * downstream can attribute the gap - an `unknown`-shaped verdict with no
   * degraded slice to pin it on, or a page with one host and no headings.
   */
  readonly attributedPerHost: boolean;
  /** Why, per host - one line each under the headline, worst first. */
  readonly degradedHosts: ReadonlyArray<FocusDegradedHost>;
  readonly labelOf: (hostId: string) => string;
}): ReactNode {
  const authStatus = useAuthStore((state) => state.status);
  const cloudVerdictLoss = useAuthStore((state) => state.cloudVerdictLoss);
  const degraded =
    !props.attributedPerHost &&
    (props.activity === "reconnecting" || props.activity === "disconnected");
  // The live region is mounted whether or not it has anything to say: a region
  // inserted together with its first content is announced far less reliably
  // than one already in the tree when the text appears. `display: contents`
  // keeps that permanence free of layout - an empty box would otherwise take a
  // slot in the page's `gap-2` column and push the first section down.
  return (
    <div role="status" aria-live="polite" className="contents">
      {degraded ? (
        <div
          data-testid="home-focus-activity-notice"
          data-activity={props.activity}
          className="flex flex-col gap-1 rounded-md bg-foreground/5 px-3 py-2 text-ui-xs break-words text-muted-foreground"
        >
          <p>{ACTIVITY_NOTICE}</p>
          {props.degradedHosts.length === 0 ? (
            <p data-testid="home-focus-activity-reason">
              {unattributedReasonLine(authStatus, cloudVerdictLoss)}
            </p>
          ) : null}
          {orderByReasonSeverity(props.degradedHosts).map((host) => (
            <p key={host.hostId} data-testid="home-focus-activity-reason">
              {degradedReasonLine(
                host.reason,
                <span className="font-medium text-foreground">
                  {props.labelOf(host.hostId)}
                </span>,
              )}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Worst first: a lost link before a reconnecting one, this client's own
 * stream before the host's cloud link. Host id order within a reason. */
const REASON_SEVERITY: Readonly<Record<FocusDegradedReason, number>> = {
  "host-lost": 0,
  "cloud-disconnected": 1,
  "host-reconnecting": 2,
  "cloud-reconnecting": 3,
};

function orderByReasonSeverity(
  hosts: ReadonlyArray<FocusDegradedHost>,
): ReadonlyArray<FocusDegradedHost> {
  // A copy and `sort`; `toSorted` would do as well, within the phone's
  // WebView floor (`clients/mobile/platform-floor.json`).
  return [...hosts].sort(
    (a, b) => REASON_SEVERITY[a.reason] - REASON_SEVERITY[b.reason],
  );
}

/**
 * The line for a degraded verdict no host can be named for: no host's
 * activity stream has reported yet. What the session knows about its own
 * sign-in is the explanation when there is one - a signed-out app opens no
 * stream at all, and an `unverified` one is holding credentials the host may
 * refuse until authn answers - so it is said here rather than a generic
 * "connecting" that would never resolve on its own.
 */
function unattributedReasonLine(
  status: AuthStatus,
  loss: CloudVerdictLoss,
): string {
  if (status === "signed-out")
    return "You're signed out, so running tasks can't be loaded.";
  if (status === "signing-in") return "Signing in…";
  if (status === "unverified") {
    switch (loss) {
      case "unreachable":
        return "Can't reach Traycer to confirm your sign-in, so running tasks may not load until it can.";
      case "session-rejected":
        return "Your session has expired. Sign in again to see running tasks.";
      case "account-unavailable":
        return "This account is no longer available, so running tasks can't be loaded.";
      case "ended-elsewhere":
        return "This window's session was ended from another window, so running tasks can't be loaded here.";
    }
  }
  return "Connecting to your computers…";
}

/**
 * The sentence for one degraded host. The two cloud reasons say what is at
 * stake rather than only what is down: that host still serves its own tasks,
 * and what goes missing is every OTHER machine's activity, which reaches this
 * page through its cloud link.
 */
function degradedReasonLine(
  reason: FocusDegradedReason,
  host: ReactNode,
): ReactNode {
  switch (reason) {
    case "host-lost":
      return <>Lost connection to {host}. Its tasks aren't shown.</>;
    case "host-reconnecting":
      return <>Reconnecting to {host}…</>;
    case "cloud-disconnected":
      return (
        <>
          {host} isn't connected to Traycer, so tasks from your other computers
          may be missing.
        </>
      );
    case "cloud-reconnecting":
      return (
        <>
          {host} is reconnecting to Traycer, so tasks from your other computers
          may be missing.
        </>
      );
  }
}

/**
 * One band of rows under a heading.
 *
 * The heading is COUNT ONLY, and the caption is a block-level sibling under it
 * rather than a flex neighbour beside it. Both halves of that matter and the
 * second is what was wrong: the caption was already a separate `<p>`, but it
 * sat on the same baseline row as the `<h2>`, so the band rendered
 * `BACKGROUND · 1 Only tasks open in this window` and read as one sentence.
 * Its own line, at `text-ui-xs`, is what makes the count scannable and the
 * caveat still available.
 *
 * Rows arrive as GROUPS, one per machine once the page names more than one.
 */
export interface HomeFocusRowGroup {
  readonly key: string;
  /** A subheading above this group's rows, or `null` for the single unlabelled
   * group a section renders when the page names one host. */
  readonly label: string | null;
  /** This group's own count, beside its subheading - the section keeps its
   * total, and the group says how much of it is here. `null` while unlabelled,
   * where the section's own heading has already said it. */
  readonly count: number | null;
  /** Marks the machine the user is working on, which leads the list. */
  readonly isActive: boolean;
  /** A coverage caveat that belongs to THIS host, not the page: the notice
   * moves under the heading it is about when only some hosts are degraded. */
  readonly notice: string | null;
  readonly rows: ReactNode;
}

function HomeFocusSection(props: {
  readonly title: string;
  readonly count: string;
  /** Each caveat on its OWN line. Two sentences joined by a separator would be
   * the same run-together defect the heading had, one level down - and the page
   * genuinely has two independent limits to state under Needs you: the
   * notification feed's reach, and the window-local background plane. */
  readonly captions: ReadonlyArray<string>;
  readonly testId: string;
  readonly id: string;
  readonly groups: ReadonlyArray<HomeFocusRowGroup>;
}): ReactNode {
  return (
    <section
      data-testid={props.testId}
      id={props.id}
      aria-labelledby={`${props.id}-heading`}
      tabIndex={-1}
      // `@container`, and it is the ROW's query rather than the viewport's:
      // every row in this section is a child of it at the section's own width,
      // so a slim Home tile in a wide window folds its rows exactly as a phone
      // does, and the mobile drawer needs no rule of its own. See
      // `home-focus-row-style.ts` for what folding means.
      className="@container flex scroll-mt-4 flex-col gap-1 outline-none"
    >
      <div className="flex min-w-0 flex-col gap-0.5 px-3 pt-4 pb-1 text-ui-xs text-muted-foreground">
        <h2
          id={`${props.id}-heading`}
          className="font-medium"
          data-testid={`${props.testId}-heading`}
        >
          {props.title} · {props.count}
        </h2>
        {/* `break-words` so a caption wraps rather than running off a phone.
            These are ordinary sentences today, but they are the page's only
            free prose and a caption is exactly where a host name or a path
            would end up. */}
        {props.captions.map((caption) => (
          <p
            key={caption}
            className="break-words"
            data-testid={`${props.testId}-caption`}
          >
            {caption}
          </p>
        ))}
      </div>
      {props.groups.map((group) =>
        // No wrapper for the unlabelled shape, so a single-host install's DOM
        // is unchanged by host grouping existing. A labelled group brings its
        // own box with it.
        group.label === null ? (
          <ul key={group.key} className="flex flex-col">
            {group.rows}
          </ul>
        ) : (
          <div key={group.key} className="flex flex-col">
            <div
              className="flex flex-col gap-0.5 px-3 pt-2 pb-1"
              data-testid={`${props.testId}-group`}
              data-host-id={group.key}
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-ui-xs text-muted-foreground">
                {/* `h3` under the section's `h2`: a reader stepping the heading
                    outline gets "Running tasks 3" then the machines under it,
                    which is the shape the page actually has. */}
                <h3
                  className="flex min-w-0 items-center font-medium"
                  data-testid={`${props.testId}-group-label`}
                >
                  {/* A host LABEL can be a fully qualified internal name
                      (<machine>.<zone>.c.<project>.internal),
                      which ran to the edge of a phone and pushed its own count
                      off the row. The name is the part that gives way, and the
                      count and the `active` pill are the parts that must not -
                      so only the name truncates, and the tooltip keeps the
                      whole thing reachable on a pointer. */}
                  <TooltipWrapper
                    label={group.label}
                    side="bottom"
                    sideOffset={undefined}
                    align={undefined}
                  >
                    <span
                      className="min-w-0 truncate"
                      data-testid={`${props.testId}-group-host`}
                    >
                      {group.label}
                    </span>
                  </TooltipWrapper>
                  {group.count === null ? null : (
                    // `whitespace-pre` holds the separator's leading space: the
                    // `h3` is a flex container now, so each child starts its
                    // own line box and normal white-space processing would drop
                    // it, leaving `host· 2`.
                    <span className="shrink-0 whitespace-pre">
                      {` · ${String(group.count)}`}
                    </span>
                  )}
                </h3>
                {group.isActive ? (
                  <span
                    className="shrink-0 rounded-sm bg-foreground/8 px-1.5 py-0.5"
                    data-testid={`${props.testId}-group-active`}
                  >
                    active
                  </span>
                ) : null}
              </div>
              {group.notice === null ? null : (
                <p
                  className="text-ui-xs break-words text-muted-foreground"
                  data-testid={`${props.testId}-group-notice`}
                >
                  {group.notice}
                </p>
              )}
            </div>
            <ul className="flex flex-col">{group.rows}</ul>
          </div>
        ),
      )}
    </section>
  );
}

/**
 * A section's rows, split by machine when the page spans more than one.
 *
 * Falls back to one unlabelled group whenever grouping is off, so a section's
 * call site is the same shape either way and the single-host page keeps the
 * exact DOM it had before host grouping existed.
 *
 * The degraded-coverage notice moves HERE from the top of the page when only
 * some hosts are degraded: the sentence belongs to the machine that earned it,
 * and a page-wide banner over a page that names its machines is telling the
 * reader less than it knows.
 */
interface HomeHostRowGroup<Row> extends Omit<HomeFocusRowGroup, "rows"> {
  readonly items: ReadonlyArray<Row>;
}

function hostRowGroups<Row>(
  rows: ReadonlyArray<Row>,
  hostIdOf: (row: Row) => string | null,
  context: {
    readonly grouping: HomeHostGrouping;
    readonly degradedHosts: ReadonlyArray<FocusDegradedHost>;
  },
): ReadonlyArray<HomeHostRowGroup<Row>> {
  const { grouping } = context;
  if (!grouping.enabled) {
    return [
      {
        key: "all",
        label: null,
        count: null,
        isActive: false,
        notice: null,
        items: rows,
      },
    ];
  }
  const degraded = new Set(context.degradedHosts.map((host) => host.hostId));
  return groupRowsByHost(rows, hostIdOf, {
    activeHostId: grouping.activeHostId,
    registryOrder: grouping.registryOrder,
  }).map((group) => ({
    key: group.hostId,
    label: grouping.labelOf(group.hostId),
    count: group.rows.length,
    isActive: group.hostId === grouping.activeHostId,
    notice: degraded.has(group.hostId) ? ACTIVITY_NOTICE : null,
    items: group.rows,
  }));
}

/**
 * One of the page's two task lists.
 *
 * The same component draws both, because they differ in exactly one thing -
 * which tasks are in them - and every other question (host grouping, the
 * background caveat, what a row looks like) has the same answer in each. Two
 * components would have been two places to keep that answer.
 *
 * The trailing prompt rows are the Needs you section's own tail: prompts no
 * task group could carry. They are LAST, under the tasks, because a row that
 * cannot say which task it belongs to is the least locatable thing here, and
 * they render outside the host groups because their own host is the one thing
 * about them that is usually known and never useful - there is no task there to
 * read them against.
 */
function HomeTaskSection(props: {
  readonly title: string;
  readonly id: string;
  readonly testId: string;
  readonly section: HomeSection;
  readonly captions: ReadonlyArray<string>;
  readonly actions: HomeFocusRowActions;
  readonly grouping: HomeHostGrouping;
  readonly degradedHosts: ReadonlyArray<FocusDegradedHost>;
  readonly disclosure: HomeFocusTaskDisclosure;
}): ReactNode {
  const { section, actions, disclosure } = props;
  const count = sectionCount(section);
  if (count === 0) return null;
  const taskGroups = hostRowGroups(section.slices, (slice) => slice.hostId, {
    grouping: props.grouping,
    degradedHosts: props.degradedHosts,
  }).map(({ items, ...group }) => ({
    ...group,
    rows: (
      <HomeFocusTaskGroups
        // Per task: only a task drawn under more than one host names the
        // machine. A bucket-wide label made an A-only sibling of an A/B task
        // read `Stop all on A` for a stop that was never scoped.
        entries={items.map((slice) => ({
          key: hostSliceKey(slice.group.epicId, slice.hostId),
          group: slice.group,
          runsElsewhere: slice.runsElsewhere,
          stopAllHostLabel: slice.splitAcrossHosts
            ? props.grouping.labelOf(slice.hostId)
            : null,
        }))}
        actions={actions}
        disclosure={disclosure}
      />
    ),
  }));
  const groups: ReadonlyArray<HomeFocusRowGroup> =
    section.prompts.length === 0
      ? taskGroups
      : [
          ...taskGroups,
          {
            key: "unplaced-prompts",
            label: null,
            count: null,
            isActive: false,
            notice: null,
            // `false`, ALWAYS, and never the page's grouping. The context means
            // "a host subheading above this row already names its machine", and
            // this group is the one that deliberately has none - so on a
            // multi-host page these rows would drop their origin chip and lose
            // the only host attribution they have.
            rows: (
              <HomeHostGroupedContext.Provider value={false}>
                {section.prompts.map((row) => (
                  <HomeFocusPromptRow
                    key={row.key}
                    row={row}
                    actions={actions}
                    showLocation
                  />
                ))}
              </HomeHostGroupedContext.Provider>
            ),
          },
        ];
  return (
    <HomeFocusSection
      title={props.title}
      count={String(count)}
      captions={props.captions}
      testId={props.testId}
      id={props.id}
      groups={groups}
    />
  );
}

/**
 * Nothing is running and nothing is pending. Home has no composer (that is
 * Start New's job), so the two ways out are links to the two surfaces that do
 * have one.
 */
function HomeFocusEmptyState(): ReactNode {
  const navigate = useNavigate();
  return (
    <div
      data-testid="home-focus-empty"
      className="flex flex-col items-center justify-center gap-2 py-[min(4rem,12vh)] text-center text-ui-sm text-muted-foreground"
    >
      <p className="font-medium text-foreground">Nothing needs you.</p>
      <p>Start a new task or open a recent one.</p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={() => {
            startNewTask({ replace: false });
          }}
          data-testid="home-focus-empty-new-task"
        >
          New task
        </Button>
        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={() => {
            navigateToTabIntent(navigate, historyTabIntent(), undefined);
          }}
          data-testid="home-focus-empty-history"
        >
          View history
        </Button>
      </div>
    </div>
  );
}

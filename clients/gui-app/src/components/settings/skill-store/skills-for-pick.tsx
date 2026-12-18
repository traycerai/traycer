import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useConfirmedSkillList,
  useDeletedSkillsQuery,
  useRereadSkillStoreOnFocus,
  useSkillListQuery,
  type SkillListAnswer,
} from "@/hooks/skill-store/use-skill-store-reads";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  acknowledgeSettingsOpenIntent,
  skillReviewStillAsked,
  useSkillReviewAsked,
  type SkillPageOpen,
  type SkillReviewIntent,
} from "@/stores/tabs/settings-open-intent-store";
import { PANEL_PANE_SELECTOR } from "@/components/settings/use-settings-anchor-reveal";
import { ActivityTab, ActivityTabDot } from "./activity-tab";
import { ReviewHistoryEntry } from "./review-history-entry";
import { DeletedSkillsTab } from "./deleted-skills-tab";
import { BuiltInFollowingDialog } from "./built-in-following-dialog";
import { SkillListTab } from "./skill-list-tab";
import { usePickListing, type PickListing } from "./use-pick-listing";
import {
  shownOverList,
  shownFromConfirmed,
  closedByRefusal,
  goneFromLists,
  confirmedAsk,
  type ConfirmedAsk,
  type ConfirmedReview,
  selectedSkillId,
  resolveWaitingSelection,
  resolveChangedSelection,
  resolveProvisionalReview,
  isListed,
  reviewSteps,
  followingAt,
  followingName,
  type OpenOverList,
  type ReviewSteps,
  type ShownOverList,
} from "./skill-open-selection";
import { RemovedSkillDialog, SkillDialog } from "./skill-dialog";
import { useAskedPage } from "./use-asked-page";
import { SkillChangeReviewDialog } from "./skill-change-review-dialog";
import { useSkillWriteOnItsWay } from "@/hooks/skill-store/use-skill-store-writes";
import { sayChangedWhileLooking } from "@/lib/skill-store/skill-store-words";
import {
  skillsPickKey,
  type SkillsPick,
  type SkillsPickEnvironment,
} from "@/lib/skill-store/skills-pick";
import {
  builtInIdOf,
  type DeletedSkill,
  type ListedSkill,
  type SkillDerivation,
  type SkillList,
  type SkillOwner,
} from "@/lib/skill-store/skill-store-answers";
import {
  listedRows,
  skillListsForActions,
  type DeletedRow,
  type ListRow,
  type SkillListsStatus,
  type WaitingLine,
} from "./skill-list-model";

/**
 * What the Skills page lists for its pick: the tabs and their counts, and the
 * dialogs opened over them. A task or bot pick lists its environment's skills.
 */
export function SkillsForPick(props: {
  readonly pick: SkillsPick;
  readonly onPick: (pick: SkillsPick) => void;
  readonly onChangeNewSkills: () => void;
}): ReactNode {
  const { environmentId } = props.pick.environment;
  const list = useSkillListQuery(environmentId);
  const userId = useAuthStore(signedInUserId);
  const queryClient = useQueryClient();
  const listKey = skillStoreQueryKeys.list(userId, environmentId);
  const subscribe = useQueryEntrySubscribe(listKey);
  // Equal reads can share both the data reference and timestamp.
  const listState = useSyncExternalStore(subscribe, () =>
    queryClient.getQueryState<SkillListAnswer>(listKey),
  );
  const deleted = useDeletedSkillsQuery(environmentId);
  const deletedKey = skillStoreQueryKeys.deleted(userId, environmentId);
  const subscribeDeleted = useQueryEntrySubscribe(deletedKey);
  const deletedState = useSyncExternalStore(subscribeDeleted, () =>
    queryClient.getQueryState<readonly DeletedSkill[] | null>(deletedKey),
  );
  const { status, removedHere, currentDeleted, deletedView } =
    skillListsForActions(listState, deletedState);
  useRereadSkillStoreOnFocus(environmentId);
  const deletedRefused = deletedState?.data === null;
  const listing = usePickListing(props.pick, list.data, removedHere);
  // A new pick starts on Skills with nothing searched. A trip through
  // Deleted keeps the search.
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState("skills");
  const pickKey = skillsPickKey(props.pick);
  const [shownPick, setShownPick] = useState(pickKey);
  if (shownPick !== pickKey) {
    setShownPick(pickKey);
    setSearch("");
    setTab("skills");
  }
  const {
    open,
    setOpen,
    shown,
    steps,
    onDecided,
    openSkill,
    openManually,
    openListed,
    clearReview,
    writing,
    askCount,
  } = usePageSelection({
    environmentId,
    listState,
    listing,
    listsStatus: status,
    deletedRows: deletedView.rows,
    deletedRefused,
    currentDeleted,
    setTab,
  });
  // A bell row about the environment moves to its tab as a press on the tab
  // does: Activity for the changed-without-approval line; Skills for several
  // skills waiting, whose Needs approval list leads that tab, with nothing
  // open over it.
  const pageOpen = useAskedPage(environmentId, (asked) => {
    setTab(asked.opens === "activity" ? "activity" : "skills");
    clearReview();
    setOpen(null);
  });
  const page = useNeedsApprovalFromTop(pageOpen);
  useReviewWithoutComputer({
    noComputer: listing.noComputer,
    deletedRefused,
    currentDeleted,
    open,
    onSelectionChange: setOpen,
  });
  const rowCount =
    listing.list === undefined
      ? undefined
      : listedRows(listing.list.groups).length;
  return (
    <>
      <Tabs
        ref={page}
        value={tab}
        onValueChange={(value) => {
          setTab(value);
          if (value !== "skills") clearReview();
          setOpen(null);
        }}
        className="gap-4"
      >
        <TabsList variant="line" size="wrap" className="w-full">
          <TabsTrigger value="skills">
            Skills
            <TabCount count={rowCount} />
          </TabsTrigger>
          <TabsTrigger value="deleted">
            Deleted
            <TabCount count={deletedView.rows?.length} />
          </TabsTrigger>
          <TabsTrigger value="activity">
            Activity
            <ActivityTabDot
              pick={props.pick}
              activityOpen={tab === "activity"}
            />
          </TabsTrigger>
        </TabsList>
        <TabsContent value="skills">
          <SkillListTab
            pick={props.pick}
            list={list}
            listing={listing}
            failed={status === "failed"}
            onRetry={() => {
              void list.refetch();
              void deleted.refetch();
            }}
            search={search}
            onSearch={setSearch}
            onPick={props.onPick}
            onChangeNewSkills={props.onChangeNewSkills}
            onOpen={openManually}
            onOpenSkill={openSkill}
          />
        </TabsContent>
        <TabsContent value="deleted">
          <DeletedSkillsTab
            environmentId={environmentId}
            view={deletedView}
            onRetry={() => {
              void list.refetch();
              void deleted.refetch();
            }}
          />
        </TabsContent>
        <TabsContent value="activity">
          <ActivityTab
            key={pageOpen?.opens === "activity" ? pageOpen.id : null}
            pick={props.pick}
            listing={listing}
            onOpen={openManually}
          />
        </TabsContent>
      </Tabs>
      {list.data === undefined || list.data === null ? null : (
        <OpenedBuiltIn
          environment={props.pick.environment}
          list={list.data}
          listing={listing}
          open={open}
          followingName={followingName(shown)}
          followingAt={followingAt(shown)}
          askCount={askCount}
          writePending={writing}
          storeStatus={status}
          onSelectionChange={setOpen}
          onOpen={openManually}
          onRemoved={() => {
            setOpen(null);
            setTab("deleted");
          }}
        />
      )}
      {shown?.kind === "skill" ? (
        <SkillDialog
          key={`${shown.skill.skillId}:${askCount}`}
          environmentId={environmentId}
          skill={shown.skill}
          historyAt={shown.historyAt}
          storeStatus={status}
          onClose={() => setOpen(null)}
          onRemoved={() => {
            setOpen(null);
            if (shown.skill.builtIn !== null) setTab("deleted");
          }}
          onReview={(change) =>
            openManually({
              kind: "review",
              skillId: shown.skill.skillId,
              version: change.version,
            })
          }
          openSource={(source) => {
            const row = sourceRow(
              list.data?.skills ?? [],
              listing.list === undefined ? [] : listedRows(listing.list.groups),
              source,
            );
            if (row === null) return null;
            return () => {
              if (row.skill === null) openManually(row.opens);
              else openListed(row.skill);
            };
          }}
        />
      ) : null}
      {shown?.kind === "removed" ? (
        <RemovedSkillDialog
          key={`${shown.row.skill.skillId}:${askCount}`}
          environmentId={environmentId}
          row={shown.row}
          owner={ownerOf(props.pick.environment)}
          historyAt={shown.historyAt}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {shown?.kind === "review" ? (
        <>
          <SkillChangeReviewDialog
            environmentId={environmentId}
            skill={shown.skill}
            change={shown.change}
            steps={steps}
            onStep={openManually}
            onSelectVersion={(version) => {
              clearReview();
              setOpen((current) =>
                current !== null &&
                (current.kind === "review" ||
                  current.kind === "built-in-waiting-review")
                  ? { ...current, version }
                  : { kind: "review", skillId: shown.skill.skillId, version },
              );
            }}
            onDecided={() => onDecided(shown)}
            onClose={() => setOpen(null)}
          />
          <ReviewBack onClose={() => setOpen(null)} />
        </>
      ) : null}
    </>
  );
}

/** A skill under Deleted belongs to the environment it was removed from. */
function ownerOf(environment: SkillsPickEnvironment): SkillOwner {
  return {
    kind: environment.personal ? "user" : "team",
    name: environment.name,
    environmentId: environment.environmentId,
  };
}

/**
 * A built-in that follows the app, opened from its row. It stays open while
 * the copy that supplies it changes, and closes when its row goes.
 */
function OpenedBuiltIn(props: {
  readonly environment: SkillsPickEnvironment;
  readonly list: SkillList;
  readonly listing: PickListing;
  readonly open: OpenOverList | null;
  readonly followingName: string | null;
  readonly followingAt: string | null;
  /** Each ask that opens something opens its dialog afresh. */
  readonly askCount: number;
  readonly writePending: boolean;
  readonly storeStatus: SkillListsStatus;
  readonly onSelectionChange: (selection: OpenOverList | null) => void;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly onRemoved: () => void;
}): ReactNode {
  const {
    listing,
    followingName,
    followingAt,
    writePending,
    onSelectionChange,
  } = props;
  const rows =
    listing.list === undefined
      ? undefined
      : // A built-in opened by name is its own row, never a team's changed
        // copy of it, which opens as a skill.
        listedRows(listing.list.groups).filter(
          (row) => row.builtIn !== null && !row.builtIn.customized,
        );
  const openName = props.open?.kind === "built-in" ? props.open.name : null;
  const openedAt =
    props.open?.kind === "built-in" ? props.open.historyAt : undefined;
  const chosen = rows?.find((row) => row.name === openName);
  const followingRow = rows?.find((row) => row.name === followingName);
  // Until a computer first answers, a built-in that follows the app has no
  // row yet, so one asked for by name waits for it rather than closing.
  const shippedReading = listing.shipped.kind === "reading";
  useLayoutEffect(() => {
    if (rows === undefined || shippedReading) return;
    if (openName !== null && chosen === undefined) onSelectionChange(null);
    else if (followingName !== null) {
      if (followingRow !== undefined)
        onSelectionChange({
          kind: "built-in",
          name: followingName,
          historyAt: followingAt ?? undefined,
        });
      else if (writePending) onSelectionChange(null);
      else onSelectionChange({ kind: "gone" });
    }
  }, [
    rows,
    shippedReading,
    chosen,
    openName,
    onSelectionChange,
    followingName,
    followingAt,
    followingRow,
    writePending,
  ]);
  if (chosen === undefined || chosen.builtIn === null) return null;
  const { skill } = chosen;
  const builtInId = chosen.builtIn.id;
  return (
    <BuiltInFollowingDialog
      key={`${chosen.builtIn.id}:${props.askCount}`}
      environment={props.environment}
      builtInId={chosen.builtIn.id}
      name={chosen.name}
      places={chosen.places}
      description={chosen.descriptionLine}
      skill={skill}
      reviewer={props.list.reviewer}
      historyAt={openedAt ?? null}
      storeStatus={props.storeStatus}
      overridden={
        skill === null &&
        props.list.skills.some(
          (entry) =>
            entry.builtIn !== null && builtInIdOf(entry.builtIn) === builtInId,
        )
      }
      client={listing.client}
      onClose={() => onSelectionChange(null)}
      onRemoved={props.onRemoved}
      onReview={(change) => {
        if (skill !== null)
          props.onOpen({
            kind: "review",
            skillId: skill.skillId,
            version: change.version,
          });
      }}
      onRestoredChange={(version) => {
        if (skill !== null)
          onSelectionChange({
            kind: "built-in",
            name: chosen.name,
            historyAt: version,
            restoredCopy: skill.skillId,
          });
      }}
    />
  );
}

/**
 * A copy's source as this pick lists it: its row, or a skill in use here that
 * the pick leaves out. Null where it has no row: removed here (even with its
 * restore waiting), not in use, not shipped by the computer viewed, or not
 * read yet. Clicking it opens what its row opens.
 */
function sourceRow(
  skills: readonly ListedSkill[],
  rows: readonly ListRow[],
  source: SkillDerivation,
): Pick<ListRow, "skill" | "opens"> | null {
  if (source.kind === "built_in") {
    const builtIns = rows.filter(
      (row) =>
        row.builtIn !== null &&
        (row.skill?.builtIn?.name ?? row.name) === source.name,
    );
    // Traycer's own where it is still listed beside a team's changed copy.
    return (
      builtIns.find((row) => row.builtIn?.customized === false) ??
      builtIns.at(0) ??
      null
    );
  }
  const row = rows.find((entry) => entry.skill?.skillId === source.skillId);
  if (row !== undefined) return row;
  const inUse = skills.find(
    (skill) => skill.skillId === source.skillId && skill.inUse !== null,
  );
  return inUse === undefined
    ? null
    : { skill: inUse, opens: { kind: "skill", skillId: inUse.skillId } };
}

/**
 * Each press of the bell's row for several skills waiting brings the Settings
 * pane back to its top, where Needs approval leads the Skills tab: Settings
 * open as a tab may have been left scrolled down that tab. The returned ref
 * goes on the page, so the pane found is the one around it.
 */
function useNeedsApprovalFromTop(
  pageOpen: SkillPageOpen | null,
): RefObject<HTMLDivElement | null> {
  const page = useRef<HTMLDivElement>(null);
  const askedId = pageOpen?.opens === "needs approval" ? pageOpen.id : null;
  useEffect(() => {
    if (askedId === null) return;
    const pane = page.current?.closest(PANEL_PANE_SELECTOR);
    if (pane !== null && pane !== undefined) pane.scrollTop = 0;
  }, [askedId]);
  return page;
}

/**
 * With no computer to read Traycer's text from, a built-in's detail cannot
 * show, so a waiting change asked for there opens as its review instead.
 */
function useReviewWithoutComputer(input: {
  readonly noComputer: boolean;
  readonly deletedRefused: boolean;
  readonly currentDeleted: readonly DeletedSkill[] | undefined;
  readonly open: OpenOverList | null;
  readonly onSelectionChange: (selection: OpenOverList) => void;
}): void {
  const {
    noComputer,
    deletedRefused,
    currentDeleted,
    open,
    onSelectionChange,
  } = input;
  useLayoutEffect(() => {
    if (!noComputer || deletedRefused) return;
    if (open?.kind === "built-in-waiting")
      onSelectionChange({
        kind:
          currentDeleted === undefined ? "built-in-waiting-review" : "review",
        skillId: open.skillId,
        version: open.version,
      });
    else if (open?.kind === "built-in" && open.fallbackReview !== undefined)
      onSelectionChange(open.fallbackReview);
  }, [noComputer, deletedRefused, currentDeleted, open, onSelectionChange]);
}

function ReviewBack(props: { readonly onClose: () => void }): ReactNode {
  const phone = useIsMobileViewport();
  const systemBack = useRunnerHostOrNull()?.systemBack ?? null;
  return phone && systemBack === null ? (
    <ReviewHistoryEntry onBack={props.onClose} />
  ) : null;
}

interface SkillListState {
  readonly data: SkillListAnswer | undefined;
  readonly dataUpdateCount: number;
}

function usePageSelection(input: {
  readonly environmentId: string;
  readonly listState: SkillListState | undefined;
  /** The pick's listing, whose Needs approval a review steps through. */
  readonly listing: PickListing;
  readonly listsStatus: SkillListsStatus;
  readonly deletedRows: readonly DeletedRow[] | undefined;
  readonly deletedRefused: boolean;
  readonly currentDeleted: readonly DeletedSkill[] | undefined;
  readonly setTab: (tab: string) => void;
}): {
  readonly open: OpenOverList | null;
  readonly setOpen: Dispatch<SetStateAction<OpenOverList | null>>;
  readonly shown: ShownOverList | null;
  /** Where the open review stands among the changes Needs approval lists. */
  readonly steps: ReviewSteps | null;
  /** The review on screen: its own Accept or Decline landed. */
  readonly onDecided: (review: ReviewShown) => void;
  readonly openSkill: (skill: ListedSkill, version: string) => void;
  readonly openManually: (selection: OpenOverList) => void;
  /** Opens a listed skill as its row would, clearing any review asked for. */
  readonly openListed: (skill: ListedSkill) => void;
  readonly clearReview: () => void;
  readonly writing: boolean;
  /**
   * How many asks have opened something here, so each opens its dialog
   * afresh, on the asked tab and entry, though that skill's was open.
   */
  readonly askCount: number;
} {
  const {
    environmentId,
    listState,
    listing,
    listsStatus,
    deletedRows,
    deletedRefused,
    currentDeleted,
    setTab,
  } = input;
  const [open, setOpen] = useState<OpenOverList | null>(null);
  const [askCount, setAskCount] = useState(0);
  const list = listState?.data;
  // A skill asked for by itself (a chat's skill card) opens as its row opens
  // it: a built-in with nothing in use opens its newest waiting change as the
  // Needs approval strip does (the list leaves out a removed one), or else as
  // Traycer's.
  const showSkill = (skill: ListedSkill): void => {
    const waiting = skill.waiting.at(-1);
    if (skill.builtIn === null || skill.inUse !== null)
      setOpen({ kind: "skill", skillId: skill.skillId });
    else if (waiting !== undefined)
      setOpen({
        kind: "built-in-waiting",
        skillId: skill.skillId,
        version: waiting.version,
      });
    else setOpen({ kind: "built-in", name: skill.builtIn.name });
  };
  const { confirmed, clearReview } = useBellReview(
    environmentId,
    listState,
    () => setTab("skills"),
    (asked) => {
      setAskCount((count) => count + 1);
      if (asked.kind === "skill") showSkill(asked.skill);
      else if (asked.kind === "review")
        setOpen({
          kind: "review",
          skillId: asked.skill.skillId,
          version: asked.version,
        });
      else setOpen(asked);
    },
  );
  const skills = list?.skills ?? [];
  const writing = useSkillWriteOnItsWay(selectedSkillId(open));
  const queue = useReviewQueue({
    listing,
    listsStatus,
    open,
    shown:
      shownOverList(open, skills, deletedRows) ??
      shownFromConfirmed(
        open,
        skills,
        listState?.dataUpdateCount ?? 0,
        confirmed,
      ),
    writing,
  });
  const { shown } = queue;
  const deletedRead = currentDeleted !== undefined || deletedRefused;
  // The decided review's change has left the lists, and the page may rename
  // its selection in the same read, so the checks below would undo the move.
  if (queue.afterDecision !== undefined) setOpen(queue.afterDecision);
  else if (closedByRefusal(open, list, shown, deletedRefused)) setOpen(null);
  else if (goneFromLists(open, list, shown, deletedRead))
    setOpen(writing ? null : { kind: "gone" });
  else {
    // A refusal waits for the review's own decision, which closes it then:
    // turned back into a built-in now, it would lose that decision.
    const resolved =
      resolveChangedSelection(open, list) ??
      resolveWaitingSelection(open, list, currentDeleted) ??
      resolveProvisionalReview(
        open,
        deletedRefused && !queue.deciding,
        currentDeleted,
      );
    if (resolved !== null) setOpen(resolved);
  }
  useEffect(() => {
    if (open?.kind === "gone") sayChangedWhileLooking();
  }, [open]);
  const openManually = (selection: OpenOverList): void => {
    clearReview();
    setOpen(selection);
  };
  const openSkill = (skill: ListedSkill, version: string): void => {
    openManually(
      skill.builtIn !== null && skill.inUse === null
        ? { kind: "built-in-waiting", skillId: skill.skillId, version }
        : { kind: "skill", skillId: skill.skillId },
    );
  };
  return {
    open,
    setOpen,
    shown,
    steps: queue.steps,
    onDecided: queue.onDecided,
    openSkill,
    openManually,
    openListed: (skill) => {
      clearReview();
      showSkill(skill);
    },
    clearReview,
    writing,
    askCount,
  };
}

/**
 * The open review's way through Needs approval: its place among the changes
 * listed, and where it goes once its own decision lands. By then the
 * decision's write has read Skills and Deleted again. Only when both reads
 * answered does the change after it take its place; otherwise, or with none
 * left, the review closes on Needs approval, which shows what is left.
 */
function useReviewQueue(input: {
  readonly listing: PickListing;
  readonly listsStatus: SkillListsStatus;
  readonly open: OpenOverList | null;
  readonly shown: ShownOverList | null;
  readonly writing: boolean;
}): {
  /**
   * What the list shows for the selection, or the review held for its
   * decision.
   */
  readonly shown: ShownOverList | null;
  readonly steps: ReviewSteps | null;
  /**
   * Where a decision that has just landed takes the review; undefined when
   * none has.
   */
  readonly afterDecision: OpenOverList | null | undefined;
  /**
   * The review on screen is the open one, and its own decision is on its
   * way.
   */
  readonly deciding: boolean;
  readonly onDecided: (review: ReviewShown) => void;
} {
  const lines = input.listing.list?.waiting;
  const [decided, setDecided] = useState<ReviewShown | null>(null);
  const held = useHeldReview(input.open, input.shown, input.writing, decided);
  if (decided !== null) setDecided(null);
  const shown = input.shown ?? held;
  const review = shown?.kind === "review" ? shown : null;
  // A held review has left the list, and keeps its place until it moves on.
  const counted =
    review !== null &&
    lines !== undefined &&
    (held !== null || isListed(review, lines));
  return {
    shown,
    steps: counted ? reviewSteps(review, lines) : null,
    afterDecision:
      decided === null
        ? undefined
        : reviewAfterDecision(decided, input.listsStatus, lines),
    deciding: input.writing && reviewOf(review, input.open),
    onDecided: setDecided,
  };
}

/**
 * The change after `decided` in Needs approval as the decision's reads left
 * it, or null, which closes the review, when those reads did not both answer.
 */
function reviewAfterDecision(
  decided: ReviewShown,
  listsStatus: SkillListsStatus,
  lines: readonly WaitingLine[] | undefined,
): OpenOverList | null {
  if (listsStatus !== "ready" || lines === undefined) return null;
  return reviewSteps(decided, lines)?.next ?? null;
}

type ReviewShown = Extract<ShownOverList, { readonly kind: "review" }>;

/**
 * The review kept on screen as last shown while its own decision is on its
 * way, since the write takes its change out of the list first: the footer
 * that hears the decision's answer has to stay. A decision that has just
 * landed was on screen, whatever the selection is called by then.
 */
function useHeldReview(
  open: OpenOverList | null,
  shown: ShownOverList | null,
  writing: boolean,
  decided: ReviewShown | null,
): ReviewShown | null {
  const [lastShown, setLastShown] = useState<ReviewShown | null>(null);
  const review = shown?.kind === "review" ? shown : null;
  if (review !== null && !sameChange(review, lastShown)) setLastShown(review);
  if (review !== null) return null;
  if (decided !== null) return decided;
  return writing && reviewOf(lastShown, open) ? lastShown : null;
}

function sameChange(review: ReviewShown, other: ReviewShown | null): boolean {
  return (
    other !== null &&
    review.skill.skillId === other.skill.skillId &&
    review.change.version === other.change.version
  );
}

function reviewOf(
  review: ReviewShown | null,
  open: OpenOverList | null,
): boolean {
  return (
    review !== null &&
    (open?.kind === "review" || open?.kind === "built-in-waiting-review") &&
    review.skill.skillId === open.skillId &&
    review.change.version === open.version
  );
}

function useBellReview(
  environmentId: string,
  listState: SkillListState | undefined,
  selectSkills: () => void,
  openAsked: (asked: ConfirmedAsk) => void,
): {
  readonly confirmed: ConfirmedReview | null;
  readonly clearReview: () => void;
} {
  const [confirmed, setConfirmed] = useState<ConfirmedReview | null>(null);
  const asked = useSkillReviewAsked(environmentId);
  const [review, setReview] = useState<SkillReviewIntent | null>(null);
  if (asked !== null && asked.id !== review?.id) {
    setReview(asked);
    selectSkills();
  }
  const askedId = asked?.id ?? null;
  useEffect(() => {
    if (askedId !== null) acknowledgeSettingsOpenIntent(askedId);
  }, [askedId]);
  const list = listState?.data;
  useAskedReview(
    environmentId,
    list === null || list === undefined ? null : review,
    (asked) => {
      if (asked.kind === "review")
        setConfirmed({
          skill: asked.skill,
          over: list?.skills ?? [],
          updateCount: listState?.dataUpdateCount ?? 0,
        });
      openAsked(asked);
    },
    (answered) =>
      setReview((current) => (current?.id === answered ? null : current)),
  );
  return { confirmed, clearReview: () => setReview(null) };
}

function useAskedReview(
  environmentId: string,
  review: SkillReviewIntent | null,
  openAsked: (asked: ConfirmedAsk) => void,
  onAnswered: (reviewId: number) => void,
): void {
  const confirm = useConfirmedSkillList(environmentId);
  const confirmPress = useEffectEvent(confirm);
  const deleted = useDeletedSkillsQuery(environmentId);
  const rereadDeleted = useEffectEvent(() => deleted.refetch());
  const stillAsked = useEffectEvent(
    (asked: SkillReviewIntent) =>
      review?.id === asked.id && skillReviewStillAsked(asked),
  );
  const answer = useEffectEvent(
    (asked: SkillReviewIntent, list: SkillListAnswer | undefined) => {
      if (review?.id !== asked.id) return;
      onAnswered(asked.id);
      if (!skillReviewStillAsked(asked) || list === undefined || list === null)
        return;
      const opened = confirmedAsk(asked.review, list.skills);
      if (opened === null) sayChangedWhileLooking();
      else openAsked(opened);
    },
  );
  useEffect(() => {
    if (review === null) return undefined;
    let current = true;
    // History may be asked of a skill removed since, which only Deleted
    // holds, so Deleted is read again with the list: a read from before the
    // removal, kept by a page that stayed open, must not decide.
    const deletedReread =
      review.review.opens.kind === "history" ? rereadDeleted() : null;
    void Promise.all([
      confirmPress(review.id, () => current && stillAsked(review)),
      deletedReread,
    ]).then(([list]) => {
      if (current) answer(review, list);
    });
    return () => {
      current = false;
    };
  }, [review]);
}

/** A tab's number, once its read has answered; none at zero, as the strip and the sidebar. */
function TabCount(props: { readonly count: number | undefined }): ReactNode {
  if (props.count === undefined || props.count === 0) return null;
  return (
    <span className="text-ui-xs font-normal text-muted-foreground tabular-nums">
      {props.count}
    </span>
  );
}

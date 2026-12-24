import {
  useEffect,
  useEffectEvent,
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
import { SkillListTab } from "./skill-list-tab";
import {
  shownOverList,
  shownFromConfirmed,
  goneFromLists,
  confirmedAsk,
  type ConfirmedAsk,
  type ConfirmedReview,
  selectedWriteId,
  isListed,
  reviewPositionOf,
  reviewSteps,
  type OpenOverList,
  type ReviewSteps,
  type ShownOverList,
} from "./skill-open-selection";
import { RemovedSkillDialog, SkillDialog } from "./skill-dialog";
import { TraycerSkillDialog } from "./traycer-skill-dialog";
import { useAskedPage } from "./use-asked-page";
import { SkillChangeReviewDialog } from "./skill-change-review-dialog";
import { useSkillWriteOnItsWay } from "@/hooks/skill-store/use-skill-store-writes";
import { sayChangedWhileLooking } from "@/lib/skill-store/skill-store-words";
import {
  skillsPickKey,
  type SkillsPick,
  type SkillsPickEnvironment,
} from "@/lib/skill-store/skills-pick";
import type {
  DeletedSkill,
  ListedSkill,
  SkillDerivation,
  SkillOwner,
} from "@/lib/skill-store/skill-store-answers";
import {
  listedRows,
  pickListing,
  skillListsForActions,
  type DeletedRow,
  type DeletedSkillsView,
  type ListRow,
  type PickListing,
  type SkillListsStatus,
  type WaitingRow,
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
  const { status, deletedRead, deletedView } = skillListsForActions(
    listState,
    deletedState,
  );
  // Either read's refusal fails both tabs, so Retry on either reads both again.
  const rereadLists = () => {
    void list.refetch();
    void deleted.refetch();
  };
  useRereadSkillStoreOnFocus(environmentId);
  const listing =
    list.data === undefined || list.data === null
      ? undefined
      : pickListing(props.pick, list.data);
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
    setOpen,
    shown,
    steps,
    onDecided,
    openManually,
    clearReview,
    askCount,
  } = usePageSelection({
    environmentId,
    listState,
    listing,
    listStatus: status,
    deletedRows: deletedView.rows,
    deletedRead,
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
            <TabCount count={skillCount(listing)} />
          </TabsTrigger>
          <TabsTrigger value="deleted">
            Deleted
            <TabCount count={deletedCount(deletedView)} />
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
            onRetry={rereadLists}
            search={search}
            onSearch={setSearch}
            onPick={props.onPick}
            onChangeNewSkills={props.onChangeNewSkills}
            onOpen={openManually}
          />
        </TabsContent>
        <TabsContent value="deleted">
          <DeletedSkillsTab
            environmentId={environmentId}
            view={deletedView}
            onRetry={rereadLists}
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
      {shown?.kind === "traycer-skill" ? (
        <TraycerSkillDialog
          key={shown.skill.name}
          environmentId={environmentId}
          skill={shown.skill}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {shown?.kind === "skill" ? (
        <SkillDialog
          key={`${shown.skill.skillId}:${askCount}`}
          environmentId={environmentId}
          skill={shown.skill}
          historyAt={shown.historyAt}
          onClose={() => setOpen(null)}
          onReview={(change) =>
            openManually({
              kind: "review",
              skillId: shown.skill.skillId,
              version: change.version,
            })
          }
          openSource={(source) => {
            const opens = sourceOpens(
              list.data?.skills ?? [],
              listing === undefined ? [] : listedRows(listing.groups),
              source,
            );
            return opens === null ? null : () => openManually(opens);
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
      {shown?.kind === "review" && list.data ? (
        <>
          <SkillChangeReviewDialog
            environmentId={environmentId}
            skill={shown.skill}
            change={shown.change}
            newSkillsMode={list.data.newSkillsMode}
            steps={steps}
            onStep={openManually}
            onDecided={() => onDecided(shown)}
            onClose={() => setOpen(null)}
          />
          <ReviewBack onClose={() => setOpen(null)} />
        </>
      ) : null}
    </>
  );
}

/** How many skills the pick lists, once the list is read. */
function skillCount(listing: PickListing | undefined): number | undefined {
  return listing === undefined ? undefined : listedRows(listing.groups).length;
}

/** How many skills Deleted lists, once it is read. */
function deletedCount({
  rows,
  traycerSkills,
}: DeletedSkillsView): number | undefined {
  return rows === undefined ? undefined : rows.length + traycerSkills.length;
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
 * What a copy's source opens: its row in this pick, or a skill in use here
 * that the pick leaves out. Null where there is neither: removed here (even
 * with its restore waiting), not in use, or not read yet.
 */
function sourceOpens(
  skills: readonly ListedSkill[],
  rows: readonly ListRow[],
  source: SkillDerivation,
): OpenOverList | null {
  if (source.kind === "traycer_skill")
    return (
      rows.find((row) => row.skill === null && row.name === source.name)
        ?.opens ?? null
    );
  const inUse = skills.find(
    (skill) => skill.skillId === source.skillId && skill.inUse !== null,
  );
  return inUse === undefined ? null : { kind: "skill", skillId: inUse.skillId };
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
  readonly listing: PickListing | undefined;
  readonly listStatus: SkillListsStatus;
  readonly deletedRows: readonly DeletedRow[] | undefined;
  readonly deletedRead: boolean;
  readonly setTab: (tab: string) => void;
}): {
  readonly setOpen: Dispatch<SetStateAction<OpenOverList | null>>;
  readonly shown: ShownOverList | null;
  /** Where the open review stands among the changes Needs approval lists. */
  readonly steps: ReviewSteps | null;
  /** The review on screen: its own Accept or Decline landed. */
  readonly onDecided: (review: ReviewShown) => void;
  readonly openManually: (selection: OpenOverList) => void;
  readonly clearReview: () => void;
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
    listStatus,
    deletedRows,
    deletedRead,
    setTab,
  } = input;
  const [open, setOpen] = useState<OpenOverList | null>(null);
  const [askCount, setAskCount] = useState(0);
  const list = listState?.data;
  const { confirmed, clearReview } = useBellReview(
    environmentId,
    listState,
    () => setTab("skills"),
    (asked) => {
      setAskCount((count) => count + 1);
      if (asked.kind === "skill")
        setOpen({ kind: "skill", skillId: asked.skill.skillId });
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
  const writing = useSkillWriteOnItsWay(selectedWriteId(open, environmentId));
  const queue = useReviewQueue({
    listing,
    listStatus,
    open,
    shown:
      shownOverList(open, skills, list?.traycerSkills ?? [], deletedRows) ??
      shownFromConfirmed(
        open,
        skills,
        listState?.dataUpdateCount ?? 0,
        confirmed,
      ),
    writing,
  });
  const { shown } = queue;
  // The decided review's change has left the list, so its move to the next one
  // comes before the check below.
  if (queue.afterDecision !== undefined) setOpen(queue.afterDecision);
  else if (goneFromLists(open, list, shown, deletedRead)) {
    setOpen(writing || list === null ? null : { kind: "gone" });
    // One of Traycer's skills leaves the list only for Deleted.
    if (writing && open?.kind === "traycer-skill") setTab("deleted");
  }
  useEffect(() => {
    if (open?.kind === "gone") sayChangedWhileLooking();
  }, [open]);
  const openManually = (selection: OpenOverList): void => {
    clearReview();
    setOpen(selection);
  };
  return {
    setOpen,
    shown,
    steps: queue.steps,
    onDecided: queue.onDecided,
    openManually,
    clearReview,
    askCount,
  };
}

/**
 * The open review's way through Needs approval: its place among the changes
 * listed, and where it goes once its own decision lands. By then the
 * decision's write has read the list again. Only when that read answered does
 * the change after it take its place; otherwise, or with none left, the review
 * closes on Needs approval, which shows what is left.
 */
function useReviewQueue(input: {
  readonly listing: PickListing | undefined;
  readonly listStatus: SkillListsStatus;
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
  readonly onDecided: (review: ReviewShown) => void;
} {
  const rows = input.listing?.waiting;
  const [decided, setDecided] = useState<ReviewShown | null>(null);
  const held = useHeldReview(input.open, input.shown, input.writing, decided);
  if (decided !== null) setDecided(null);
  const shown = held ?? input.shown;
  const review = shown?.kind === "review" ? shown : null;
  // A held review has left the list, and keeps its place until it moves on.
  const counted =
    review !== null &&
    rows !== undefined &&
    ((input.shown === null && held !== null) || isListed(review, rows));
  return {
    shown,
    steps: counted
      ? reviewSteps(reviewPositionOf(review.skill, review.change.at), rows)
      : null,
    afterDecision:
      decided === null
        ? undefined
        : reviewAfterDecision(decided, input.listStatus, rows),
    onDecided: setDecided,
  };
}

/**
 * The skill after `decided` in Needs approval as the decision's read left it,
 * or null, which closes the review, when that read did not answer.
 */
function reviewAfterDecision(
  decided: ReviewShown,
  listStatus: SkillListsStatus,
  rows: readonly WaitingRow[] | undefined,
): OpenOverList | null {
  if (listStatus !== "ready" || rows === undefined) return null;
  return (
    reviewSteps(reviewPositionOf(decided.skill, decided.change.at), rows)
      ?.next ?? null
  );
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
  // Keep the review body and footer stable while its own decision is in flight,
  // even if a background refetch adds or removes a sibling waiting change.
  if (writing && reviewOf(lastShown, open)) return lastShown;
  if (
    review !== null &&
    (lastShown === null ||
      review.skill !== lastShown.skill ||
      review.change !== lastShown.change)
  ) {
    setLastShown(review);
  }
  if (review !== null) return null;
  if (decided !== null) return decided;
  return null;
}

function reviewOf(
  review: ReviewShown | null,
  open: OpenOverList | null,
): boolean {
  return (
    review !== null &&
    open?.kind === "review" &&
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

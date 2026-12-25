import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { addSkillDialog } from "@/components/settings/settings-lazy";
import { useQueryClient } from "@tanstack/react-query";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useConfirmedSkillList,
  useDeletedSkillsQuery,
  useRereadSkillStoreEachRound,
  useRereadSkillStoreOnFocus,
  useSkillListQuery,
  type SkillListAnswer,
} from "@/hooks/skill-store/use-skill-store-reads";
import { useEnvironmentReachLine } from "@/components/settings/environment/environment-reach-line";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import {
  acknowledgeSettingsOpenIntent,
  skillReviewStillAsked,
  useSkillReviewAsked,
  type SkillPageOpen,
  type SkillReviewIntent,
} from "@/stores/tabs/settings-open-intent-store";
import { PANEL_PANE_SELECTOR } from "@/components/settings/use-settings-anchor-reveal";
import { ActivityTab, ActivityTabDot } from "./activity-tab";
import { AddSkillButton } from "./add-skill-button";
import { ReviewHistoryEntry } from "./review-history-entry";
import { DeletedSkillsTab } from "./deleted-skills-tab";
import { NeedsApproval } from "./needs-approval";
import { SkillListRead } from "./skill-list-read";
import { SkillListTab, type TableBot } from "./skill-list-tab";
import {
  ALL_OPEN,
  NO_TICKS,
  OPENING_BOT_VIEW,
  OPENING_VIEW,
  type ChangeSkillListView,
  type SkillListView,
  type SkillTicks,
} from "./skill-list-view";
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
  openOnceClosed,
  type OpenOverList,
  type ReviewSteps,
  type ShownOverList,
} from "./skill-open-selection";
import { RemovedSkillDialog, SkillDialog } from "./skill-dialog";
import { LOCK_TOOLTIP_VIEWER } from "./skill-dialog-words";
import { SkillsOffNote } from "./skills-off-note";
import { SkillsPageShell } from "./skills-page-shell";
import { SkillsSettingsTab } from "./skills-settings-tab";
import { TraycerSkillDialog } from "./traycer-skill-dialog";
import { ViewerLock } from "./viewer-lock";
import { useAskedPage } from "./use-asked-page";
import { SkillChangeReviewDialog } from "./skill-change-review-dialog";
import { useSkillWriteOnItsWay } from "@/hooks/skill-store/use-skill-store-writes";
import { botPlaceOf } from "@/lib/skill-store/skill-applies-to";
import { sayChangedWhileLooking } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import type {
  DeletedSkill,
  SkillDerivation,
  SkillList,
  SkillOwner,
} from "@/lib/skill-store/skill-store-answers";
import {
  listRows,
  skillListsForActions,
  TRAYCER_SOURCE,
  waitingRows,
  type DeletedRow,
  type ListRow,
  type SkillListsStatus,
  type WaitingRow,
} from "./skill-list-model";

const TABS = [
  "skills",
  "needs-approval",
  "activity",
  "deleted",
  "settings",
] as const;
type SkillsPageTab = (typeof TABS)[number];

/**
 * The line under the title. A person's skills reach every computer of theirs,
 * also one that is in no environment, so it names that one while it is picked.
 */
function useSkillsReachLine(): string | null {
  const sidebarPick = useEnvironmentPick();
  return useEnvironmentReachLine({
    localHostName: null,
    usedOnHostName: sidebarPick.kind === "local" ? sidebarPick.hostName : null,
  });
}

/**
 * The Skills page of one environment: the header, its tabs, and the dialogs
 * opened over them. `canAdd` is false until the person is known to have the
 * environment, and `viewsOnly` until they are known to be a viewer there.
 */
export function SkillsPage(props: {
  readonly environment: SkillsPickEnvironment;
  readonly canAdd: boolean;
  readonly viewsOnly: boolean;
}): ReactNode {
  const { environment } = props;
  const canAdd = props.canAdd && !props.viewsOnly;
  const { environmentId } = environment;
  const reachLine = useSkillsReachLine();
  const lists = useSkillLists(environment);
  const { read } = lists;
  const failed = lists.status === "failed";
  const [tab, setTab] = useState<SkillsPageTab>("skills");
  const tables = useSkillTables();
  const selection = usePageSelection({
    environmentId,
    listState: lists.listState,
    waiting: read?.waiting,
    listStatus: lists.status,
    deletedRows: lists.deletedView.rows,
    deletedRead: lists.deletedRead,
    setTab,
  });
  const { openManually } = selection;
  // A press on a tab, and a bell row about the environment, show that tab with
  // nothing open over it.
  const showTab = (shownTab: SkillsPageTab) => {
    setTab(shownTab);
    selection.clear();
  };
  const addSkill = useAddSkillOpen(canAdd);
  const pageOpen = useAskedPage(environmentId, ({ opens }) => {
    if (typeof opens === "string") {
      showTab(opens === "activity" ? "activity" : "needs-approval");
      return;
    }
    const { skillsOf, hostId } = opens;
    tables.openBots({
      ...botPlaceOf(skillsOf),
      taskId: skillsOf.taskId,
      hostId,
    });
    showTab("skills");
  });
  const page = usePageFromTop(pageOpen);
  /**
   * Shows a tab from inside another one. The pressed control goes with its own
   * tab, so the keyboard goes on from the button of the one shown.
   */
  const moveToTab = (shownTab: SkillsPageTab) => {
    showTab(shownTab);
    page.current
      ?.querySelectorAll<HTMLElement>('[role="tab"]')
      .item(TABS.indexOf(shownTab))
      .focus();
  };
  /** Opens the whole list from elsewhere on the page, with these ticks. */
  const showList = (ticks: SkillTicks) => {
    tables.showAll(null, ticks);
    moveToTab("skills");
  };
  return (
    <ViewerLock.Provider value={props.viewsOnly ? LOCK_TOOLTIP_VIEWER : null}>
      <SkillsPageShell
        description={reachLine}
        actions={
          <AddSkillButton
            onAdd={
              canAdd
                ? () =>
                    addSkill.openAddSkill({
                      repository: null,
                      bot: tab === "skills" ? tables.bot : null,
                    })
                : null
            }
          />
        }
      >
        <Tabs
          ref={page}
          value={tab}
          onValueChange={(value) => {
            const pressed = TABS.find((entry) => entry === value);
            if (pressed !== undefined) showTab(pressed);
          }}
          className="gap-4"
        >
          <TabsList variant="line" size="wrap" className="w-full">
            <TabsTrigger value="skills">Skills</TabsTrigger>
            <TabsTrigger value="needs-approval">
              Needs approval
              <WaitingCount count={read?.waiting.length ?? 0} />
            </TabsTrigger>
            <TabsTrigger value="activity">
              Activity
              <ActivityTabDot
                environmentId={environmentId}
                activityOpen={tab === "activity"}
              />
            </TabsTrigger>
            <TabsTrigger value="deleted">Deleted</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
          </TabsList>
          {tab === "settings" ? null : (
            <SkillsOffNote environmentId={environmentId} />
          )}
          <TabsContent value="skills">
            <SkillListTab
              environment={environment}
              rows={read?.rows}
              failed={failed}
              onRetry={lists.reread}
              bot={tables.bot}
              onWholeList={() => {
                tables.closeBots();
                moveToTab("skills");
              }}
              view={tables.view}
              onView={tables.onView}
              onOpen={(opened) => {
                // What it opens on is the newest there is, not what the last
                // round left in the list.
                lists.reread();
                openManually(opened);
              }}
            />
          </TabsContent>
          <TabsContent value="needs-approval">
            <SkillListRead
              environmentName={environment.name}
              failed={failed}
              onRetry={lists.reread}
            >
              {read === null ? null : (
                <NeedsApproval
                  environment={environment}
                  rows={read.waiting}
                  newSkillsMode={read.list.newSkillsMode}
                  newSkillsIn={read.list.newSkillsIn}
                  onChangeNewSkills={() => moveToTab("settings")}
                  onOpenReview={(row) =>
                    openManually({
                      kind: "review",
                      skillId: row.skill.skillId,
                      version: row.changes[0].version,
                      fromSkill: false,
                    })
                  }
                />
              )}
            </SkillListRead>
          </TabsContent>
          <TabsContent value="activity">
            <ActivityTab
              key={pageOpen?.opens === "activity" ? pageOpen.id : null}
              environment={environment}
              rows={read?.rows}
              onOpen={openManually}
            />
          </TabsContent>
          <TabsContent value="deleted">
            <DeletedSkillsTab
              environmentId={environmentId}
              view={lists.deletedView}
              onRetry={lists.reread}
            />
          </TabsContent>
          {/* Its controls are the stops for Tab. The panel itself would be one that nothing shows. */}
          <TabsContent value="settings" tabIndex={-1}>
            <SkillsSettingsTab
              environment={environment}
              failed={failed}
              onRetry={lists.reread}
              onShowTraycerSkills={() =>
                showList({ ...NO_TICKS, source: new Set([TRAYCER_SOURCE]) })
              }
              onImportMore={
                canAdd
                  ? (repository) =>
                      addSkill.openAddSkill({ repository, bot: null })
                  : null
              }
            />
          </TabsContent>
        </Tabs>
        {read === null ? null : (
          <OpenedOverTabs
            environment={environment}
            read={read}
            selection={selection}
          />
        )}
        {addSkill.open === null ? null : (
          <addSkillDialog.Component
            environment={environment}
            {...addSkill.open}
            onAdded={(shownOn) => {
              if (shownOn === "skills")
                tables.showAll(addSkill.open?.bot ?? null, NO_TICKS);
              moveToTab(shownOn);
            }}
            onClose={addSkill.closeAddSkill}
          />
        )}
      </SkillsPageShell>
    </ViewerLock.Provider>
  );
}

/**
 * The Skills tab's two tables: the whole list, and one bot's while the person
 * came for it, over the list as they left it.
 */
function useSkillTables(): {
  /** Whose table shows; null while the whole list does. */
  readonly bot: TableBot | null;
  /** The shown table's, as `onView` changes it. */
  readonly view: SkillListView;
  readonly onView: ChangeSkillListView;
  readonly openBots: (bot: TableBot) => void;
  readonly closeBots: () => void;
  /** Shows the bot's table, or the whole list for null, with these ticks, nothing searched and no heading folded. */
  readonly showAll: (bot: TableBot | null, ticks: SkillTicks) => void;
} {
  const [list, setList] = useState<SkillListView>(OPENING_VIEW);
  const [bots, setBots] = useState<{
    readonly bot: TableBot;
    readonly view: SkillListView;
  } | null>(null);
  const changeBots: ChangeSkillListView = (change) =>
    setBots((shown) =>
      shown === null ? null : { ...shown, view: change(shown.view) },
    );
  return {
    bot: bots?.bot ?? null,
    view: bots?.view ?? list,
    onView: bots === null ? setList : changeBots,
    openBots: (bot) => setBots({ bot, view: OPENING_BOT_VIEW }),
    closeBots: () => setBots(null),
    showAll: (bot, ticks) => {
      const all = (view: SkillListView): SkillListView => ({
        ...view,
        search: "",
        ticks,
        folding: ALL_OPEN,
      });
      if (bot !== null) {
        setBots((shown) => ({
          bot,
          view: all(shown?.view ?? OPENING_BOT_VIEW),
        }));
        return;
      }
      setBots(null);
      setList(all);
    },
  };
}

/** What Add skill opens on. */
interface AddSkillStart {
  /** A repository to import more of; null with nothing given yet. */
  readonly repository: string | null;
  /** The bot whose table it was pressed on; null anywhere else. */
  readonly bot: TableBot | null;
}

/** Add skill, null while it is closed. It closes when the person may no longer add. */
function useAddSkillOpen(canAdd: boolean): {
  readonly open: AddSkillStart | null;
  readonly openAddSkill: (start: AddSkillStart) => void;
  readonly closeAddSkill: () => void;
} {
  const [open, setOpen] = useState<AddSkillStart | null>(null);
  if (open !== null && !canAdd) setOpen(null);
  return {
    open,
    openAddSkill: setOpen,
    closeAddSkill: () => setOpen(null),
  };
}

/** The list as last read, with what the tabs draw from it. */
interface ReadList {
  readonly list: SkillList;
  readonly rows: readonly ListRow[];
  /** What Needs approval lists. */
  readonly waiting: readonly WaitingRow[];
}

/** The page's two reads, the list and Deleted, and what they say together. */
function useSkillLists(environment: SkillsPickEnvironment) {
  const { environmentId } = environment;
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
  useRereadSkillStoreOnFocus(environmentId);
  useRereadSkillStoreEachRound(environmentId);
  const answer = list.data ?? null;
  // Null until the list has answered, and when it was refused.
  const read: ReadList | null =
    answer === null
      ? null
      : {
          list: answer,
          rows: listRows(environment, answer),
          waiting: waitingRows(environment, answer.skills),
        };
  return {
    ...skillListsForActions(listState, deletedState),
    read,
    listState,
    // Either read's refusal fails every tab over them, so Retry reads both.
    reread: () => {
      void list.refetch();
      void deleted.refetch();
    },
  };
}

/** What a press on the page opened: a skill, one of Traycer's, a removed one, or a review. */
function OpenedOverTabs(props: {
  readonly environment: SkillsPickEnvironment;
  readonly read: ReadList;
  readonly selection: PageSelection;
}): ReactNode {
  const { environment, read } = props;
  const { environmentId } = environment;
  const { shown, steps, askCount, openManually, onDecided, close, clear } =
    props.selection;
  return (
    <>
      {shown?.kind === "traycer-skill" ? (
        <TraycerSkillDialog
          key={shown.skill.name}
          environmentId={environmentId}
          skill={shown.skill}
          onClose={close}
        />
      ) : null}
      {shown?.kind === "skill" ? (
        <SkillDialog
          key={`${shown.skill.skillId}:${askCount}`}
          environment={environment}
          skill={shown.skill}
          historyAt={shown.historyAt}
          onClose={close}
          onReview={(change) =>
            openManually({
              kind: "review",
              skillId: shown.skill.skillId,
              version: change.version,
              fromSkill: true,
            })
          }
          openSource={(source) => {
            const opens = sourceOpens(read.rows, source);
            return opens === null ? null : () => openManually(opens);
          }}
        />
      ) : null}
      {shown?.kind === "removed" ? (
        <RemovedSkillDialog
          key={`${shown.row.skill.skillId}:${askCount}`}
          environmentId={environmentId}
          row={shown.row}
          owner={ownerOf(environment)}
          historyAt={shown.historyAt}
          onClose={close}
        />
      ) : null}
      {shown?.kind === "review" ? (
        <>
          <SkillChangeReviewDialog
            environmentId={environmentId}
            skill={shown.skill}
            change={shown.change}
            newSkillsMode={read.list.newSkillsMode}
            steps={steps}
            onStep={openManually}
            onDecided={() => onDecided(shown)}
            onClose={close}
            onLeave={clear}
          />
          <ReviewBack onClose={close} />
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
 * What a copy's source opens: its row in the list. Null where there is none:
 * removed here (even with its restore waiting), not in use, or not read yet.
 */
function sourceOpens(
  rows: readonly ListRow[],
  source: SkillDerivation,
): OpenOverList | null {
  const row = rows.find(({ skill, name }) =>
    source.kind === "traycer_skill"
      ? skill === null && name === source.name
      : skill?.skillId === source.skillId,
  );
  return row?.opens ?? null;
}

/**
 * Each press of the bell's row for several skills waiting, and each opening of
 * a bot's skills, brings the Settings pane back to its top, where Needs
 * approval and the table start: Settings open as a tab may have been left
 * scrolled down. The returned ref goes on the page, so the pane found is the
 * one around it.
 */
function usePageFromTop(
  pageOpen: SkillPageOpen | null,
): RefObject<HTMLDivElement | null> {
  const page = useRef<HTMLDivElement>(null);
  const askedId =
    pageOpen === null || pageOpen.opens === "activity" ? null : pageOpen.id;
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

interface PageSelection {
  readonly shown: ShownOverList | null;
  /** Where the open review stands among the changes Needs approval lists. */
  readonly steps: ReviewSteps | null;
  /** The review on screen: its own Accept or Decline landed. */
  readonly onDecided: (review: ReviewShown) => void;
  readonly openManually: (selection: OpenOverList) => void;
  readonly close: () => void;
  /** Closes what is open and drops an ask that is not confirmed yet. */
  readonly clear: () => void;
  /**
   * How many asks have opened something here, so each opens its dialog
   * afresh, on the asked tab and entry, though that skill's was open.
   */
  readonly askCount: number;
}

function usePageSelection(input: {
  readonly environmentId: string;
  readonly listState: SkillListState | undefined;
  /** What Needs approval lists, which a review steps through. */
  readonly waiting: readonly WaitingRow[] | undefined;
  readonly listStatus: SkillListsStatus;
  readonly deletedRows: readonly DeletedRow[] | undefined;
  readonly deletedRead: boolean;
  readonly setTab: (tab: SkillsPageTab) => void;
}): PageSelection {
  const {
    environmentId,
    listState,
    waiting,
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
    setTab,
    (asked) => {
      setAskCount((count) => count + 1);
      if (asked.kind === "skill")
        setOpen({ kind: "skill", skillId: asked.skill.skillId });
      else if (asked.kind === "review")
        setOpen({
          kind: "review",
          skillId: asked.skill.skillId,
          version: asked.version,
          fromSkill: false,
        });
      else setOpen(asked);
    },
  );
  const skills = list?.skills ?? [];
  const writing = useSkillWriteOnItsWay(selectedWriteId(open, environmentId));
  const onceClosed = openOnceClosed(open, skills);
  const queue = useReviewQueue({
    rows: waiting,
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
    onceClosed,
    writing,
  });
  const { shown } = queue;
  // The decided review's change has left the list, so its move to the next one
  // comes before the check below.
  if (queue.afterDecision !== undefined) setOpen(queue.afterDecision);
  else if (goneFromLists(open, list, shown, deletedRead))
    setOpen(writing || list === null ? null : { kind: "gone" });
  useEffect(() => {
    if (open?.kind === "gone") sayChangedWhileLooking();
  }, [open]);
  const show = (selection: OpenOverList | null): void => {
    clearReview();
    setOpen(selection);
  };
  return {
    shown,
    steps: queue.steps,
    onDecided: queue.onDecided,
    openManually: show,
    close: () => setOpen(onceClosed),
    clear: () => show(null),
    askCount,
  };
}

/**
 * The open review's way through Needs approval: its place among the changes
 * listed, and where it goes once its own decision lands. By then the
 * decision's write has read the list again. Only when that read answered does
 * the change after it take its place; otherwise, or with none left, the review
 * closes.
 */
function useReviewQueue(input: {
  readonly rows: readonly WaitingRow[] | undefined;
  readonly listStatus: SkillListsStatus;
  readonly open: OpenOverList | null;
  readonly shown: ShownOverList | null;
  /** What closing the review leaves open. */
  readonly onceClosed: OpenOverList | null;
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
  const { rows } = input;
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
        : (reviewAfterDecision(decided, input.listStatus, rows) ??
          input.onceClosed),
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
  setTab: (tab: SkillsPageTab) => void,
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
    setTab(asked.review.opens.kind === "review" ? "needs-approval" : "skills");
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

/** How many skills wait, beside the tab's name; nothing at zero, as in the sidebar. */
function WaitingCount(props: { readonly count: number }): ReactNode {
  if (props.count === 0) return null;
  return (
    <span className="text-ui-xs font-normal text-muted-foreground tabular-nums">
      {props.count}
    </span>
  );
}

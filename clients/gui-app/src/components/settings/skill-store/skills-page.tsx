import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Laptop } from "lucide-react";
import { toast } from "sonner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useDeletedSkillsQuery,
  useRereadSkillStoreEachRound,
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
  useSkillPageAsked,
  type SkillPageOpen,
  type SkillReviewIntent,
} from "@/stores/tabs/settings-open-intent-store";
import { HostOverviewTabCount } from "@/components/settings/panels/host-overview-tabs";
import { PANEL_PANE_SELECTOR } from "@/components/settings/use-settings-anchor-reveal";
import { useSkillOpenGuard } from "./open-skills-page";
import { AddSkillButton } from "./add-skill-button";
import { AddSkillDialog } from "./add-skill-dialog";
import { ReviewHistoryEntry } from "./review-history-entry";
import { HistoryTab } from "./history-tab";
import { InstalledTab } from "./installed-tab";
import { NeedsApproval } from "./needs-approval";
import { SkillListRead } from "./skill-list-read";
import { SkillListTab, type TableBot } from "./skill-list-tab";
import {
  NO_TICKS,
  OPENING_BOT_VIEW,
  OPENING_VIEW,
  showingAll,
  type ChangeSkillListView,
  type SkillListView,
  type SkillTicks,
} from "./skill-list-view";
import {
  shownOverList,
  goneFromLists,
  askStanding,
  endedReads,
  type AskedList,
  type AskStanding,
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
import { SourcesTab } from "./sources-tab";
import { useComparedChangesReadAhead } from "./skill-version-change";
import { TraycerSkillDialog } from "./traycer-skill-dialog";
import { ViewerLock } from "./viewer-lock";
import { useAskedPage } from "./use-asked-page";
import { useKeptTables } from "./use-kept-tables";
import {
  SkillChangeReviewDialog,
  type Said,
} from "./skill-change-review-dialog";
import { useSkillWriteOnItsWay } from "@/hooks/skill-store/use-skill-store-writes";
import { botPlaceOf } from "@/lib/skill-store/skill-applies-to";
import { sayChangedWhileLooking } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import {
  isNewSkill,
  type DeletedSkill,
  type SkillDerivation,
  type SkillList,
  type SkillOwner,
} from "@/lib/skill-store/skill-store-answers";
import {
  listRows,
  skillListsForActions,
  waitingRows,
  type DeletedRow,
  type ListRow,
  type SkillListsStatus,
  type WaitingRow,
} from "./skill-list-model";

const TABS = [
  "shared",
  "needs-approval",
  "history",
  "sources",
  "installed",
] as const;
type SkillsPageTab = (typeof TABS)[number];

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
  const lists = useSkillLists(environment);
  const { read } = lists;
  const failed = lists.status === "failed";
  const [tab, setTab] = useState<SkillsPageTab>("shared");
  const tables = useSkillTables();
  const kept = useKeptTables();
  const selection = usePageSelection({
    environmentId,
    listState: lists.listState,
    waiting: read?.waiting,
    listStatus: lists.status,
    deletedRows: lists.deletedRows,
    deletedRead: lists.deletedRead,
    setTab,
    showHistory: () => {
      kept.history.onReset();
      setTab("history");
    },
  });
  const { openManually } = selection;
  // A press on a tab, and a bell row about the environment, show that tab with
  // nothing open over it.
  const showTab = (shownTab: SkillsPageTab) => {
    setTab(shownTab);
    selection.clear();
  };
  const addSkill = useAddSkillOpen(canAdd);
  const pageOpen = useAskedPage(selection.pageAsked, ({ opens }) => {
    if (typeof opens === "string") {
      // Nothing set before may hide what the bell told of.
      if (opens === "activity") kept.history.onReset();
      else kept.needsApproval.onReset();
      showTab(opens === "activity" ? "history" : "needs-approval");
      return;
    }
    const { skillsOf, hostId } = opens;
    tables.openBots({
      ...botPlaceOf(skillsOf),
      taskId: skillsOf.taskId,
      hostId,
    });
    showTab("shared");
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
    moveToTab("shared");
  };
  return (
    <ViewerLock.Provider value={props.viewsOnly ? LOCK_TOOLTIP_VIEWER : null}>
      <SkillsPageShell
        environment={environment}
        actions={
          <AddSkillButton
            onAdd={
              canAdd
                ? () =>
                    addSkill.openAddSkill(tab === "shared" ? tables.bot : null)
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
            <TabsTrigger value="shared">Shared</TabsTrigger>
            <TabsTrigger value="needs-approval">
              Needs approval
              <WaitingCount count={read?.waiting.length ?? 0} />
            </TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
            <TabsTrigger value="sources">Sources</TabsTrigger>
            {/* The tabs before this one are the environment's, and it a computer's. */}
            <span
              aria-hidden
              className="mx-1 h-4 w-px shrink-0 self-center bg-border max-sm:hidden"
            />
            <TabsTrigger value="installed">
              <Laptop aria-hidden />
              Installed
            </TabsTrigger>
          </TabsList>
          {tab === "sources" || tab === "installed" ? null : (
            <SkillsOffNote environmentId={environmentId} />
          )}
          {/* Each tab's controls are the stops for Tab. The panel itself would be one that nothing shows. */}
          <TabsContent value="shared" tabIndex={-1}>
            <SkillListTab
              environment={environment}
              rows={read?.rows}
              failed={failed}
              onRetry={lists.reread}
              bot={tables.bot}
              onWholeList={() => {
                tables.closeBots();
                moveToTab("shared");
              }}
              view={tables.view}
              onView={tables.onView}
              onOpen={(opened) => {
                // What it opens on is the newest there is, not what the last
                // round left in the list.
                lists.reread();
                openManually(opened);
              }}
              onReview={(skill, change) =>
                openManually({
                  kind: "review",
                  skillId: skill.skillId,
                  version: change.version,
                  fromSkill: false,
                  through: null,
                })
              }
            />
          </TabsContent>
          <TabsContent value="needs-approval" tabIndex={-1}>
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
                  kept={kept.needsApproval}
                  onSources={() => moveToTab("sources")}
                  onOpenReview={(row, through) =>
                    openManually({
                      kind: "review",
                      skillId: row.skill.skillId,
                      version: row.changes[0].version,
                      fromSkill: false,
                      through,
                    })
                  }
                />
              )}
            </SkillListRead>
          </TabsContent>
          <TabsContent value="history" tabIndex={-1}>
            <HistoryTab
              key={pageOpen?.opens === "activity" ? pageOpen.id : null}
              environment={environment}
              rows={read?.rows}
              kept={kept.history}
              onOpen={openManually}
              onSources={() => moveToTab("sources")}
            />
          </TabsContent>
          <TabsContent value="sources" tabIndex={-1}>
            <SourcesTab
              environment={environment}
              failed={failed}
              onRetry={lists.reread}
              onShowSkills={(sources) =>
                showList({ ...NO_TICKS, source: new Set(sources) })
              }
            />
          </TabsContent>
          <TabsContent value="installed" tabIndex={-1}>
            <InstalledTab kept={kept.installed} />
          </TabsContent>
        </Tabs>
        {read === null ? null : (
          <OpenedOverTabs
            environment={environment}
            read={read}
            tab={tab}
            botInShared={tables.bot}
            selection={selection}
          />
        )}
        {addSkill.open === null ? null : (
          <AddSkillDialog
            environment={environment}
            bot={addSkill.open.bot}
            onAdded={(shownOn) => {
              if (shownOn === "shared")
                tables.showAll(addSkill.open?.bot ?? null, NO_TICKS);
              else if (shownOn === "history") kept.history.onReset();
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
 * The Shared tab's two tables: the whole list, and one bot's while the person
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
      if (bot !== null) {
        setBots((shown) => ({
          bot,
          view: showingAll(shown?.view ?? OPENING_BOT_VIEW, ticks),
        }));
        return;
      }
      setBots(null);
      setList((view) => showingAll(view, ticks));
    },
  };
}

/** Add skill, null while it is closed. It closes when the person may no longer add. */
function useAddSkillOpen(canAdd: boolean): {
  /** `bot`: the one whose table it was pressed on; null anywhere else. */
  readonly open: { readonly bot: TableBot | null } | null;
  readonly openAddSkill: (bot: TableBot | null) => void;
  readonly closeAddSkill: () => void;
} {
  const [open, setOpen] = useState<{ readonly bot: TableBot | null } | null>(
    null,
  );
  if (open !== null && !canAdd) setOpen(null);
  return {
    open,
    openAddSkill: (bot) => setOpen({ bot }),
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
  readonly tab: SkillsPageTab;
  /** Whose list Shared has open; null for the whole one. */
  readonly botInShared: TableBot | null;
  readonly selection: PageSelection;
}): ReactNode {
  const { environment, read } = props;
  const { environmentId } = environment;
  const { shown, steps, askCount, openManually, onDecided, close, clear } =
    props.selection;
  // Whose list the skill stands over.
  const bot = props.tab === "shared" ? props.botInShared : null;
  // The arrows of the open review, and its decision, lead to one of these.
  useComparedChangesReadAhead(
    environmentId,
    [steps?.next, steps?.previous].flatMap((step) => {
      const row = read.waiting.find(
        ({ skill }) => skill.skillId === step?.skillId,
      );
      if (row === undefined) return [];
      const { skill, changes } = row;
      return [
        {
          skillId: skill.skillId,
          beforeVersion: isNewSkill(skill) ? null : skill.shared,
          version: changes[0].version,
        },
      ];
    }),
  );
  return (
    <>
      {shown?.kind === "traycer-skill" ? (
        <TraycerSkillDialog
          key={shown.skill.name}
          environment={environment}
          bot={bot}
          skill={shown.skill}
          onClose={close}
        />
      ) : null}
      {shown?.kind === "skill" ? (
        <SkillDialog
          key={`${shown.skill.skillId}:${askCount}`}
          environment={environment}
          bot={bot}
          skill={shown.skill}
          listed={read.list.skills}
          historyAt={shown.historyAt}
          onHistoryMissing={props.selection.toHistory}
          deleted={props.selection.keptForText}
          afterReview={props.selection.afterReview}
          onUnsaved={props.selection.onUnsaved}
          discardRequest={props.selection.discardRequest}
          onClose={close}
          onReview={(change) =>
            openManually({
              kind: "review",
              skillId: shown.skill.skillId,
              version: change.version,
              fromSkill: true,
              through: null,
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
          onHistoryMissing={props.selection.toHistory}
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
            said={props.selection.said}
            opening={askCount}
            onDecided={(said) =>
              onDecided({ review: shown, opening: askCount, said })
            }
            onUndecided={() =>
              onDecided({ review: shown, opening: askCount, said: null })
            }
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

interface PageSelection {
  readonly pageAsked: SkillPageOpen | null;
  readonly discardRequest: {
    readonly cancel: () => void;
    readonly discard: () => void;
  } | null;
  readonly shown: ShownOverList | null;
  /** Where the open review stands among the changes Needs approval lists. */
  readonly steps: ReviewSteps | null;
  /** The review on screen: its own Accept or Decline landed. */
  readonly onDecided: (decision: Decision) => void;
  /** What the decision came to that led to the review shown; null for none. */
  readonly said: Said | null;
  readonly openManually: (selection: OpenOverList) => void;
  readonly close: () => void;
  /** Closes what is open and drops an ask that has not opened yet. */
  readonly clear: () => void;
  /** The same, for the page's History, which has what the open skill's own does not. */
  readonly toHistory: () => void;
  /**
   * How many asks have opened something here, so each opens its dialog
   * afresh, on the asked tab and entry, though that skill's was open. It tells
   * one opening from another: a decision belongs to the one it was made in.
   */
  readonly askCount: number;
  /** The skill shown has left the list, and stays open for the text typed into it. */
  readonly keptForText: boolean;
  /** The skill shown was opened by closing a review that it had opened. */
  readonly afterReview: boolean;
  /** Whether text typed into the skill shown is not saved. */
  readonly onUnsaved: (unsaved: boolean) => void;
}

function usePageSelection(input: {
  readonly environmentId: string;
  readonly listState: AskedList | undefined;
  /** What Needs approval lists, which a review steps through. */
  readonly waiting: readonly WaitingRow[] | undefined;
  readonly listStatus: SkillListsStatus;
  readonly deletedRows: readonly DeletedRow[] | undefined;
  readonly deletedRead: boolean;
  readonly setTab: (tab: SkillsPageTab) => void;
  /** Shows the page's History, with nothing set there before to hide a change. */
  readonly showHistory: () => void;
}): PageSelection {
  const {
    environmentId,
    listState,
    waiting,
    listStatus,
    deletedRows,
    deletedRead,
    setTab,
    showHistory,
  } = input;
  const [open, setOpen] = useState<OpenOverList | null>(null);
  const [askCount, setAskCount] = useState(0);
  const [afterReview, setAfterReview] = useState(false);
  const { said, tell, forget } = useSaid();
  const list = listState?.data;
  const skills = list?.skills ?? [];
  const writing = useSkillWriteOnItsWay(selectedWriteId(open, environmentId));
  const onceClosed = openOnceClosed(open, skills);
  const queue = useReviewQueue({
    rows: waiting,
    listStatus,
    open,
    opening: askCount,
    shown: shownOverList(open, skills, list?.traycerSkills ?? [], deletedRows),
    onceClosed,
    writing,
  });
  const text = useKeptForText(open, queue.shown);
  const shown = text.kept ?? queue.shown;
  const leave = (gone: OpenOverList | null): void => {
    const toHistory = gone?.kind === "history";
    if (toHistory) showHistory();
    setOpen(gone === null || toHistory ? null : { kind: "gone" });
  };
  // The decided review's change has left the list, so its move to the next one
  // comes before the check below.
  if (queue.afterDecision !== null) {
    const { opens, said: outcome, inWindow, closes } = queue.afterDecision;
    setOpen(opens);
    if (outcome !== null) tell(outcome, inWindow);
    if (closes) setAfterReview(onceClosed !== null);
  } else if (
    text.kept === null &&
    goneFromLists(open, list, shown, deletedRead)
  )
    leave(writing || list === null ? null : open);
  useEffect(() => {
    if (open?.kind === "gone") sayChangedWhileLooking();
  }, [open]);
  // After the checks above, so that what an ask opens is what stays open.
  const { pageAsked, discardRequest, clearReview } = useSkillRequests({
    protect: shown?.kind === "skill" && text.unsaved,
    discard: () => setOpen(null),
    environmentId,
    listState,
    setTab,
    showHistory,
    openAsked: (asked) => {
      setAskCount((count) => count + 1);
      forget();
      setOpen(asked);
    },
  });
  const show = (selection: OpenOverList | null): void => {
    clearReview();
    setAfterReview(false);
    forget();
    setOpen(selection);
  };
  return {
    pageAsked,
    discardRequest,
    shown,
    steps: queue.steps,
    onDecided: queue.onDecided,
    said,
    openManually: show,
    close: () => {
      setAfterReview(onceClosed !== null);
      setOpen(onceClosed);
    },
    clear: () => show(null),
    toHistory: () => {
      show(null);
      showHistory();
    },
    askCount,
    keptForText: text.kept !== null,
    afterReview,
    onUnsaved: text.onUnsaved,
  };
}

/**
 * What the last decision came to: a notice once the window is closed. With the
 * next change on screen it is only said, since a notice would lie over that
 * one's buttons.
 */
function useSaid(): {
  /** For the review on screen; null for nothing to say there. */
  readonly said: Said | null;
  readonly tell: (words: string, inWindow: boolean) => void;
  readonly forget: () => void;
} {
  const [told, setTold] = useState<{
    readonly said: Said;
    readonly inWindow: boolean;
  } | null>(null);
  useEffect(() => {
    if (told !== null && !told.inWindow) toast.success(told.said.words);
  }, [told]);
  return {
    said: told?.inWindow === true ? told.said : null,
    tell: (words, inWindow) =>
      setTold({ said: { words, nth: (told?.said.nth ?? 0) + 1 }, inWindow }),
    forget: () => setTold(null),
  };
}

/**
 * The open skill as last shown, once it has left the list with text typed into
 * it that is not saved: the person closes it, not whoever deleted it.
 */
function useKeptForText(
  open: OpenOverList | null,
  shown: ShownOverList | null,
): {
  readonly kept: SkillShown | null;
  readonly unsaved: boolean;
  readonly onUnsaved: (unsaved: boolean) => void;
} {
  const [unsaved, setUnsaved] = useState(false);
  const [last, setLast] = useState<SkillShown | null>(null);
  const skill = shown?.kind === "skill" ? shown : null;
  if (skill !== null && skill.skill !== last?.skill) setLast(skill);
  const isOpen =
    (open?.kind === "skill" || open?.kind === "history") &&
    open.skillId === last?.skill.skillId;
  return {
    unsaved,
    kept: unsaved && skill === null && isOpen ? last : null,
    onUnsaved: setUnsaved,
  };
}

type SkillShown = Extract<ShownOverList, { readonly kind: "skill" }>;

/**
 * The open review's way through Needs approval: its place among the changes
 * listed, and where it goes once its own decision lands. By then the
 * decision's write has read the list again. Only when that read answered does
 * the change after it take its place; otherwise, or with none left, the review
 * closes.
 */
function useReviewQueue(input: QueueNow & { readonly writing: boolean }): {
  /**
   * What the list shows for the selection, or the review held for its
   * decision.
   */
  readonly shown: ShownOverList | null;
  readonly steps: ReviewSteps | null;
  /** Null when no decision has just landed. */
  readonly afterDecision: AfterDecision | null;
  readonly onDecided: (decision: Decision) => void;
} {
  const { rows } = input;
  const [decided, setDecided] = useState<Decision | null>(null);
  const held = useHeldReview(
    input.open,
    input.shown,
    input.writing,
    decided?.review ?? null,
  );
  if (decided !== null) setDecided(null);
  const shown = held ?? input.shown;
  const review = shown?.kind === "review" ? shown : null;
  const through = input.open?.kind === "review" ? input.open.through : null;
  // A held review has left the list, and keeps its place until it moves on.
  const counted =
    review !== null &&
    rows !== undefined &&
    ((input.shown === null && held !== null) || isListed(review, rows));
  return {
    shown,
    steps: counted
      ? reviewSteps(
          reviewPositionOf(review.skill, review.change.at),
          rows,
          through,
        )
      : null,
    afterDecision: decided === null ? null : afterDecision(decided, input),
    onDecided: setDecided,
  };
}

/** What the queue goes on from. */
interface QueueNow {
  readonly rows: readonly WaitingRow[] | undefined;
  readonly listStatus: SkillListsStatus;
  readonly open: OpenOverList | null;
  readonly opening: number;
  /** What the list has for `open`. */
  readonly shown: ShownOverList | null;
  /** What closing the review leaves open. */
  readonly onceClosed: OpenOverList | null;
}

interface AfterDecision {
  readonly opens: OpenOverList | null;
  /** What it came to; null where that is told already. */
  readonly said: string | null;
  /** The next review's window says so. */
  readonly inWindow: boolean;
  /** The review closes as the person would close it. */
  readonly closes: boolean;
}

/**
 * Where the answer to a decision takes the page: it closes or moves on only the
 * opening that the decision was made in. The bell or a chat's card can have
 * opened something else meanwhile, or the same again. That stays, but for a
 * change that the decision settled too.
 */
function afterDecision(
  { review, opening, said }: Decision,
  now: QueueNow,
): AfterDecision {
  const { open, onceClosed } = now;
  const settled =
    said !== null &&
    now.shown === null &&
    open?.kind === "review" &&
    open.skillId === review.skill.skillId;
  if (opening !== now.opening && !settled)
    return { opens: open, said, inWindow: false, closes: false };
  if (said === null)
    return { opens: onceClosed, said, inWindow: false, closes: true };
  const opens =
    reviewAfterDecision(
      review,
      now.listStatus,
      now.rows,
      open?.kind === "review" ? open.through : null,
    ) ?? onceClosed;
  return { opens, said, inWindow: opens?.kind === "review", closes: false };
}

/**
 * The skill after `decided` in Needs approval as the decision's read left it,
 * or null, which closes the review, when that read did not answer.
 */
function reviewAfterDecision(
  decided: ReviewShown,
  listStatus: SkillListsStatus,
  rows: readonly WaitingRow[] | undefined,
  through: readonly string[] | null,
): OpenOverList | null {
  if (listStatus !== "ready" || rows === undefined) return null;
  return (
    reviewSteps(
      reviewPositionOf(decided.skill, decided.change.at),
      rows,
      through,
    )?.next ?? null
  );
}

type ReviewShown = Extract<ShownOverList, { readonly kind: "review" }>;

/** The review on screen as it was decided, and what came of it. */
interface Decision {
  readonly review: ReviewShown;
  /** The opening that it was made in. */
  readonly opening: number;
  /** Null where it came too late, or nobody knows whether it landed. */
  readonly said: string | null;
}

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

interface SkillRequests {
  readonly protect: boolean;
  readonly discard: () => void;
  readonly environmentId: string;
  readonly listState: AskedList | undefined;
  readonly setTab: (tab: SkillsPageTab) => void;
  readonly showHistory: () => void;
  readonly openAsked: (asked: OpenOverList) => void;
}

/** A request can arrive while editing, or the editor can become dirty during its list read. */
function useSkillRequests(input: SkillRequests) {
  const held = useSkillOpenGuard(input.protect, input.discard);
  const page = useSkillPageAsked(input.environmentId);
  const review = useSkillReviewAsked(input.environmentId);
  const { clearReview, pending } = useBellReview(
    input,
    input.protect ? null : review,
  );
  const current = page ?? review;
  const waiting =
    current !== null || (pending !== null && skillReviewStillAsked(pending));
  return {
    clearReview,
    pageAsked: input.protect ? null : page,
    discardRequest:
      held ??
      (input.protect && waiting
        ? {
            cancel: () => {
              if (current !== null) acknowledgeSettingsOpenIntent(current.id);
              clearReview();
            },
            discard: input.discard,
          }
        : null),
  };
}

/**
 * What the bell or a chat's card asks this page to open. It opens from the list
 * the page holds, with the page's reads behind it, as a pressed row does. What
 * that list does not show waits for the list to be read again: then it opens,
 * or has gone meanwhile. A read that failed opens nothing.
 */
function useBellReview(input: SkillRequests, asked: SkillReviewIntent | null) {
  const { environmentId, listState, setTab, showHistory, openAsked } = input;
  const list = useSkillListQuery(environmentId);
  const deleted = useDeletedSkillsQuery(environmentId);
  const [pending, setPending] = useState<{
    readonly ask: SkillReviewIntent;
    readonly readsBefore: number;
  } | null>(null);
  const [goneAskId, setGoneAskId] = useState<number | null>(null);
  if (asked !== null && asked.id !== pending?.ask.id) {
    setPending({ ask: asked, readsBefore: endedReads(listState) });
    setTab(asked.review.opens.kind === "review" ? "needs-approval" : "shared");
  }
  const standing =
    pending === null || input.protect
      ? null
      : askStanding(pending.ask.review, listState, pending.readsBefore);
  // The page that was opened for the ask has begun both reads already, and
  // these join them. Only where they decide what opens do they begin anew: a
  // read from before the ask may not know of it yet.
  const reread = useEffectEvent(() => {
    const cancelRefetch = standing?.kind !== "held";
    void list.refetch({ cancelRefetch });
    void deleted.refetch({ cancelRefetch });
  });
  const askedId = asked?.id ?? null;
  useEffect(() => {
    if (askedId === null) return;
    reread();
    acknowledgeSettingsOpenIntent(askedId);
  }, [askedId]);
  const finish = (ask: SkillReviewIntent, answer: AskStanding) => {
    setPending(null);
    if (!skillReviewStillAsked(ask)) return;
    if ("opens" in answer) openAsked(answer.opens);
    else if (answer.kind === "gone") {
      if (ask.review.opens.kind === "review") setGoneAskId(ask.id);
      else showHistory();
    }
  };
  // Not before the store has let go of it, or the check above takes it again.
  if (
    asked === null &&
    pending !== null &&
    standing !== null &&
    standing.kind !== "reading"
  ) {
    finish(pending.ask, standing);
  }
  useEffect(() => {
    if (goneAskId !== null) sayChangedWhileLooking();
  }, [goneAskId]);
  return { clearReview: () => setPending(null), pending: pending?.ask ?? null };
}

/** How many skills wait, beside the tab's name; nothing at zero, as in the sidebar. */
function WaitingCount(props: { readonly count: number }): ReactNode {
  if (props.count === 0) return null;
  return (
    <HostOverviewTabCount
      count={props.count}
      counted="waiting"
      testId="skills-needs-approval-count"
    />
  );
}

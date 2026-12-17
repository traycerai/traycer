import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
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
  type SkillReviewIntent,
} from "@/stores/tabs/settings-open-intent-store";
import { ActivityTab, ActivityTabDot } from "./activity-tab";
import { ReviewHistoryEntry } from "./review-history-entry";
import { DeletedSkillsTab } from "./deleted-skills-tab";
import { TeamViewingHostPicker } from "@/components/settings/environment/team-viewing-host-picker";
import { BuiltInFollowingDialog } from "./built-in-following-dialog";
import { SkillListTab } from "./skill-list-tab";
import { usePickListing, type PickListing } from "./use-pick-listing";
import {
  shownWithConfirmed,
  closedByRefusal,
  type ConfirmedReview,
  selectedSkillId,
  resolveWaitingSelection,
  resolveChangedSelection,
  resolveProvisionalReview,
  followingName,
  type OpenOverList,
  type ShownOverList,
} from "./skill-open-selection";
import { SkillDialog } from "./skill-dialog";
import { useAskedActivity } from "./use-asked-activity";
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
  SkillList,
} from "@/lib/skill-store/skill-store-answers";
import {
  listedRows,
  skillListsForActions,
  type ListRow,
  type SkillListsStatus,
} from "./skill-list-model";

/**
 * What the Skills page lists for its pick: the tabs and their counts, and the
 * dialogs opened over them. A task or bot pick lists its environment's skills.
 */
export function SkillsForPick(props: {
  readonly pick: SkillsPick;
  readonly onPick: (pick: SkillsPick) => void;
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
  const [picking, setPicking] = useState(false);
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
    openSkill,
    openManually,
    openListed,
    clearReview,
    writing,
  } = usePageSelection({
    environmentId,
    listState,
    deletedRefused,
    currentDeleted,
    setTab,
  });
  // The bell's line moves to Activity as a press on its tab does.
  const activityOpen = useAskedActivity(environmentId, () => {
    setTab("activity");
    clearReview();
    setOpen(null);
  });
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
        value={tab}
        onValueChange={(value) => {
          setTab(value);
          if (value !== "skills") clearReview();
          setOpen(null);
        }}
        className="gap-4"
      >
        <TabsList variant="line" size="wrap">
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
            onPickHost={() => setPicking(true)}
            onPick={props.onPick}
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
            key={activityOpen}
            pick={props.pick}
            listing={listing}
            onOpen={openManually}
          />
        </TabsContent>
      </Tabs>
      <TeamViewingHostPicker
        open={picking}
        onOpenChange={setPicking}
        configurationName={props.pick.environment.name}
      />
      {list.data === undefined || list.data === null ? null : (
        <OpenedBuiltIn
          environment={props.pick.environment}
          list={list.data}
          listing={listing}
          open={open}
          followingName={followingName(shown)}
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
          key={shown.skill.skillId}
          environmentId={environmentId}
          skill={shown.skill}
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
      {shown?.kind === "review" ? (
        <>
          <SkillChangeReviewDialog
            environmentId={environmentId}
            skill={shown.skill}
            change={shown.change}
            onClose={() => setOpen(null)}
          />
          <ReviewBack onClose={() => setOpen(null)} />
        </>
      ) : null}
    </>
  );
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
  readonly writePending: boolean;
  readonly storeStatus: SkillListsStatus;
  readonly onSelectionChange: (selection: OpenOverList | null) => void;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly onRemoved: () => void;
}): ReactNode {
  const { listing, followingName, writePending, onSelectionChange } = props;
  const rows =
    listing.list === undefined
      ? undefined
      : listedRows(listing.list.groups).filter((row) => row.builtIn !== null);
  const openName = props.open?.kind === "built-in" ? props.open.name : null;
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
        onSelectionChange({ kind: "built-in", name: followingName });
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
    followingRow,
    writePending,
  ]);
  if (chosen === undefined || chosen.builtIn === null) return null;
  const { skill } = chosen;
  return (
    <BuiltInFollowingDialog
      key={chosen.builtIn.id}
      environment={props.environment}
      builtInId={chosen.builtIn.id}
      name={chosen.name}
      places={chosen.places}
      description={chosen.descriptionLine}
      skill={skill}
      reviewer={props.list.reviewer}
      storeStatus={props.storeStatus}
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
  if (source.kind === "built_in")
    return (
      rows.find(
        (row) =>
          row.builtIn !== null &&
          (row.skill?.builtIn?.name ?? row.name) === source.name,
      ) ?? null
    );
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
  readonly deletedRefused: boolean;
  readonly currentDeleted: readonly DeletedSkill[] | undefined;
  readonly setTab: (tab: string) => void;
}): {
  readonly open: OpenOverList | null;
  readonly setOpen: Dispatch<SetStateAction<OpenOverList | null>>;
  readonly shown: ShownOverList | null;
  readonly openSkill: (skill: ListedSkill, version: string) => void;
  readonly openManually: (selection: OpenOverList) => void;
  /** Opens a listed skill as its row would, clearing any review asked for. */
  readonly openListed: (skill: ListedSkill) => void;
  readonly clearReview: () => void;
  readonly writing: boolean;
} {
  const { environmentId, listState, deletedRefused, currentDeleted, setTab } =
    input;
  const [open, setOpen] = useState<OpenOverList | null>(null);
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
    (skill, version) => {
      if (version === null) showSkill(skill);
      else setOpen({ kind: "review", skillId: skill.skillId, version });
    },
  );
  const shown = shownWithConfirmed(
    open,
    list?.skills ?? [],
    listState?.dataUpdateCount ?? 0,
    confirmed,
  );
  const openSkillId = selectedSkillId(open);
  const writing = useSkillWriteOnItsWay(openSkillId);
  if (closedByRefusal(open, list, shown, deletedRefused)) setOpen(null);
  else if (
    list !== undefined &&
    list !== null &&
    openSkillId !== null &&
    shown === null
  )
    setOpen(writing ? null : { kind: "gone" });
  else {
    const resolved =
      resolveChangedSelection(open, list) ??
      resolveWaitingSelection(open, list, currentDeleted) ??
      resolveProvisionalReview(open, deletedRefused, currentDeleted);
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
    openSkill,
    openManually,
    openListed: (skill) => {
      clearReview();
      showSkill(skill);
    },
    clearReview,
    writing,
  };
}

function useBellReview(
  environmentId: string,
  listState: SkillListState | undefined,
  selectSkills: () => void,
  openAsked: (skill: ListedSkill, version: string | null) => void,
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
    (skill, version) => {
      if (version !== null)
        setConfirmed({
          skill,
          over: list?.skills ?? [],
          updateCount: listState?.dataUpdateCount ?? 0,
        });
      openAsked(skill, version);
    },
    (answered) =>
      setReview((current) => (current?.id === answered ? null : current)),
  );
  return { confirmed, clearReview: () => setReview(null) };
}

function useAskedReview(
  environmentId: string,
  review: SkillReviewIntent | null,
  openAsked: (skill: ListedSkill, version: string | null) => void,
  onAnswered: (reviewId: number) => void,
): void {
  const confirm = useConfirmedSkillList(environmentId);
  const confirmPress = useEffectEvent(confirm);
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
      const { skillId, version } = asked.review;
      const skill = list.skills.find((entry) => entry.skillId === skillId);
      // A skill opens while the list holds it; a review, for a reviewer,
      // while its change still waits.
      if (
        skill !== undefined &&
        (version === null ||
          (skill.reviewer &&
            skill.waiting.some((change) => change.version === version)))
      )
        openAsked(skill, version);
      else sayChangedWhileLooking();
    },
  );
  useEffect(() => {
    if (review === null) return undefined;
    let current = true;
    void confirmPress(review.id, () => current && stillAsked(review)).then(
      (list) => {
        if (current) answer(review, list);
      },
    );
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

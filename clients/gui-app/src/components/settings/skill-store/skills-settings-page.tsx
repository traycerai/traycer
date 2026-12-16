import {
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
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
import { ReviewHistoryEntry } from "./review-history-entry";
import { DeletedSkillsTab } from "./deleted-skills-tab";
import { BuiltInSkillsTab } from "./built-in-skills-tab";
import { InfoTip } from "./info-tip";
import { SkillListTab } from "./skill-list-tab";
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
import { SkillChangeReviewDialog } from "./skill-change-review-dialog";
import { useSkillWriteOnItsWay } from "@/hooks/skill-store/use-skill-store-writes";
import { sayChangedWhileLooking } from "@/lib/skill-store/skill-store-words";
import type {
  DeletedSkill,
  ListedSkill,
} from "@/lib/skill-store/skill-store-answers";
import {
  hasSkillRow,
  skillListsForActions,
  type LevelFilter,
} from "./skill-list-model";

/**
 * The Skills page where settings are open for an environment: the team's
 * skill store in Skills and Deleted, which need no computer.
 */
export function SkillsSettingsPage(props: {
  readonly environmentId: string;
}): ReactNode {
  const list = useSkillListQuery(props.environmentId);
  const userId = useAuthStore(signedInUserId);
  const queryClient = useQueryClient();
  const listKey = skillStoreQueryKeys.list(userId, props.environmentId);
  const subscribe = useQueryEntrySubscribe(listKey);
  // Equal reads can share both the data reference and timestamp.
  const listState = useSyncExternalStore(subscribe, () =>
    queryClient.getQueryState<SkillListAnswer>(listKey),
  );
  const deleted = useDeletedSkillsQuery(props.environmentId);
  const deletedKey = skillStoreQueryKeys.deleted(userId, props.environmentId);
  const subscribeDeleted = useQueryEntrySubscribe(deletedKey);
  const deletedState = useSyncExternalStore(subscribeDeleted, () =>
    queryClient.getQueryState<readonly DeletedSkill[] | null>(deletedKey),
  );
  const { status, removedHere, currentDeleted, deletedView } =
    skillListsForActions(listState, deletedState);
  useRereadSkillStoreOnFocus(props.environmentId);
  // The page is keyed by the configuration, so leaving it or switching
  // configuration drops these. A trip through Deleted does not.
  const [filter, setFilter] = useState<LevelFilter>("all");
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState("skills");
  const {
    open,
    setOpen,
    shown,
    openSkill,
    openManually,
    clearReview,
    writing,
  } = usePageSelection({
    environmentId: props.environmentId,
    listState,
    deletedRefused: deletedState?.data === null,
    currentDeleted,
    setTab,
  });
  const rowCount = list.data?.skills.filter(hasSkillRow).length;
  return (
    <SettingsPanelShell
      title="Skills"
      titleInfo={
        <InfoTip
          label="Instructions agents follow for a kind of task."
          mark="info"
          side="bottom"
        />
      }
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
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
          <TabsTrigger value="built-in">Built-in</TabsTrigger>
          <TabsTrigger value="deleted">
            Deleted
            <TabCount count={deletedView.rows?.length} />
          </TabsTrigger>
        </TabsList>
        <TabsContent value="skills">
          <SkillListTab
            list={list}
            filter={filter}
            search={search}
            onFilter={setFilter}
            onSearch={setSearch}
            onOpenSkill={openSkill}
            onOpen={openManually}
          />
        </TabsContent>
        <TabsContent value="built-in">
          <BuiltInSkillsTab
            environmentId={props.environmentId}
            list={list}
            deleted={deleted}
            storeStatus={status}
            removedHere={removedHere}
            currentDeleted={currentDeleted}
            open={open}
            followingName={followingName(shown)}
            writePending={writing}
            onOpen={openManually}
            onSelectionChange={setOpen}
            onOpenSkill={openSkill}
            onRemoved={() => {
              setOpen(null);
              setTab("deleted");
            }}
          />
        </TabsContent>
        <TabsContent value="deleted">
          <DeletedSkillsTab
            environmentId={props.environmentId}
            view={deletedView}
            onRetry={() => {
              void list.refetch();
              void deleted.refetch();
            }}
          />
        </TabsContent>
      </Tabs>
      {shown?.kind === "skill" ? (
        <SkillDialog
          key={shown.skill.skillId}
          environmentId={props.environmentId}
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
        />
      ) : null}
      {shown?.kind === "review" ? (
        <>
          <SkillChangeReviewDialog
            environmentId={props.environmentId}
            skill={shown.skill}
            change={shown.change}
            onClose={() => setOpen(null)}
          />
          <ReviewBack onClose={() => setOpen(null)} />
        </>
      ) : null}
    </SettingsPanelShell>
  );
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
  readonly clearReview: () => void;
  readonly writing: boolean;
} {
  const { environmentId, listState, deletedRefused, currentDeleted, setTab } =
    input;
  const [open, setOpen] = useState<OpenOverList | null>(null);
  const list = listState?.data;
  // A skill asked for by itself (a chat's skill card) opens as its row opens
  // it: on Built-in, a built-in with nothing in use opens its newest waiting
  // change as the Needs approval strip does (the catalog leaves out a removed
  // one), or else as Traycer's.
  const showSkill = (skill: ListedSkill): void => {
    if (skill.builtIn !== null) setTab("built-in");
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
    const builtIn = skill.builtIn !== null;
    if (builtIn) setTab("built-in");
    openManually(
      builtIn && skill.inUse === null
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

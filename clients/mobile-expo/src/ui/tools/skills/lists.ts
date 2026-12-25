import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  listRows,
  skillListsForActions,
  waitingRows,
  type DeletedSkillsView,
  type ListRow,
  type SkillListsStatus,
  type WaitingRow,
} from "@/components/settings/skill-store/skill-list-model";
import {
  botTableContents,
  tableContents,
  type TableContents,
} from "@/components/settings/skill-store/skill-table-model";
import {
  SKILL_STORE_ROUND_MS,
  useDeletedSkillsQuery,
  useSkillListQuery,
  useSkillStoreViewer,
  type SkillListAnswer,
} from "@/hooks/skill-store/use-skill-store-reads";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import type {
  DeletedSkill,
  SkillList,
} from "@/lib/skill-store/skill-store-answers";
import type { BotPlace } from "@/lib/skill-store/skill-store-words";
import { useScreenActive } from "../../shell/stack";
import { useSkillEnvironment } from "./scope";

/** The list as last read, with what the pages draw from it. */
export interface ReadList {
  readonly list: SkillList;
  readonly rows: readonly ListRow[];
  readonly waiting: readonly WaitingRow[];
}

export interface SkillLists {
  readonly status: SkillListsStatus;
  readonly deletedRead: boolean;
  readonly deletedView: DeletedSkillsView;
  /** Null until the list has answered, and when it was refused. */
  readonly read: ReadList | null;
  /** The store refused this person the environment. */
  readonly refused: boolean;
  /** Read since the page opened, so what it lacks is gone, not just unread. */
  readonly fresh: { readonly list: boolean; readonly deleted: boolean };
  readonly reread: () => Promise<unknown>;
}

/** Equal answers share their data, so the entry's own state says it was read. */
function useEntryState<T>(queryKey: QueryKey) {
  const client = useQueryClient();
  return useSyncExternalStore(useQueryEntrySubscribe(queryKey), () =>
    client.getQueryState<T>(queryKey),
  );
}

/** The list and the removed skills, and what they say together. */
export function useSkillLists(): SkillLists {
  const environment = useSkillEnvironment();
  const { environmentId } = environment;
  const { userId } = useSkillStoreViewer();
  const list = useSkillListQuery(environmentId);
  const deleted = useDeletedSkillsQuery(environmentId);
  const listState = useEntryState<SkillListAnswer>(
    skillStoreQueryKeys.list(userId, environmentId),
  );
  const deletedState = useEntryState<readonly DeletedSkill[] | null>(
    skillStoreQueryKeys.deleted(userId, environmentId),
  );
  const answer = list.data ?? null;
  const read = useMemo(
    (): ReadList | null =>
      answer === null
        ? null
        : {
            list: answer,
            rows: listRows(environment, answer),
            waiting: waitingRows(environment, answer.skills),
          },
    [answer, environment],
  );
  const status = useMemo(
    () => skillListsForActions(listState, deletedState),
    [listState, deletedState],
  );
  const { refetch: rereadList } = list;
  const { refetch: rereadDeleted } = deleted;
  return {
    ...status,
    read,
    refused: list.isFetchedAfterMount && list.data === null,
    fresh: {
      list: list.isFetchedAfterMount,
      deleted: deleted.isFetchedAfterMount,
    },
    reread: () => Promise.all([rereadList(), rereadDeleted()]),
  };
}

/**
 * Reads what changes in the store again when the page comes to the front, and
 * every few minutes while it stays there. The store tells nobody of a change.
 */
export function useKeptFresh(): void {
  const { environmentId } = useSkillEnvironment();
  const { userId } = useSkillStoreViewer();
  const client = useQueryClient();
  const active = useScreenActive();
  useEffect(() => {
    if (!active) return undefined;
    const reread = () =>
      void client.invalidateQueries(
        { queryKey: skillStoreQueryKeys.changing(userId, environmentId) },
        { cancelRefetch: false },
      );
    reread();
    const round = setInterval(reread, SKILL_STORE_ROUND_MS);
    return () => clearInterval(round);
  }, [active, client, environmentId, userId]);
}

/** The rows of the list, or of the one bot whose skills are shown. */
export function useSkillTable(bot: BotPlace | null): TableContents | null {
  const environment = useSkillEnvironment();
  const rows = useSkillLists().read?.rows ?? null;
  return useMemo(() => {
    if (rows === null) return null;
    return bot === null
      ? tableContents(environment, rows)
      : botTableContents(environment, bot, rows);
  }, [bot, environment, rows]);
}

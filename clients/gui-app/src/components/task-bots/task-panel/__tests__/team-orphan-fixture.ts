/**
 * A Team chat only the task's census reads as a bot: no stated kind, no thread,
 * under a parent the task does not hold.
 */
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  EMPTY_RECORD_STAND_INS,
  type ChatProjection,
} from "@/stores/epics/open-epic/types";

export const TEAM_ORPHAN = "team-orphan";
export const TEAM_PARENT = "team-parent";
export const TEAM_RECORD_OWNER = "env_team_census";

/** A finished labelling run with nothing left unchecked. */
export const TEAM_CENSUS_DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

export type TeamOrphanTaskState = Pick<
  OpenEpicState,
  | "chats"
  | "chatRecords"
  | "hostTransportStatus"
  | "snapshotLoaded"
  | "chatRecordListAuthoritative"
  | "accessLost"
  | "permissionRole"
  | "ordinaryTeamCensusHostId"
  | "recordStandIns"
  | "chatMigration"
>;

/**
 * A task holding `chats` and the orphan on `hostId`. The census admits the
 * orphan as a bot only once it has `settled`.
 */
export function teamOrphanTaskState(input: {
  readonly chats: ReadonlyArray<ChatProjection>;
  readonly hostId: string;
  readonly title: string;
  readonly settled: boolean;
}): TeamOrphanTaskState {
  const all = [
    ...input.chats,
    chatProjection(TEAM_ORPHAN, {
      title: input.title,
      userId: TEAM_RECORD_OWNER,
      hostId: input.hostId,
      parentId: TEAM_PARENT,
      parentKind: "none",
    }),
  ];
  const slice = {
    allIds: all.map((chat) => chat.id),
    byId: Object.fromEntries(all.map((chat) => [chat.id, chat])),
  };
  return {
    chats: slice,
    chatRecords: slice,
    hostTransportStatus: "open",
    snapshotLoaded: true,
    chatRecordListAuthoritative: true,
    accessLost: false,
    permissionRole: "editor",
    ordinaryTeamCensusHostId: input.hostId,
    recordStandIns: EMPTY_RECORD_STAND_INS,
    chatMigration: input.settled
      ? {
          generation: "generation-1",
          seq: 1,
          result: TEAM_CENSUS_DONE,
          lastFinished: null,
        }
      : EMPTY_CHAT_MIGRATION_SLICE,
  };
}

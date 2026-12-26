/**
 * The steps of a Start page's first message, written to the stores as its
 * stage and the composer's actions write them.
 */
import type { JsonContent } from "@traycer/protocol/common/registry";
import { createEpicRequestSchemaV15 } from "@traycer/protocol/host/epic/unary-schemas";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  markStartPageSending,
  openStartPageChat,
} from "@/lib/sandboxes/start-page-opening";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import {
  useStagedSandboxStore,
  type StagedSandboxPhase,
} from "@/stores/composer/staged-sandbox-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import {
  draftRuntimeRegistry,
  type DraftRuntime,
  type DraftSubmissionAttempt,
} from "@/stores/home/draft-runtime-registry";
import type { StartPageTask } from "@/stores/sandboxes/opening-send-store";

export function stageTakesStartPage(
  draftId: string,
  surfaceKey: string,
  phase: StagedSandboxPhase,
): void {
  const stages = useStagedSandboxStore.getState();
  stages.stage(surfaceKey, STAGED_NEW_TARGET);
  stages.report(surfaceKey, { phase, ownerId: draftId, sendTaken: true });
}

export function sendStartPage(draftId: string, content: JsonContent): void {
  openStartPageChat({ draftId, content, settings: PICKED_SETTINGS });
}

export interface SentCreate {
  readonly runtime: DraftRuntime;
  readonly attempt: DraftSubmissionAttempt;
}

/** The draft's create goes out, and the stage is done with it. */
export function startPageCreateGoesOut(
  draftId: string,
  surfaceKey: string,
  task: StartPageTask,
): SentCreate {
  const runtime = draftRuntimeRegistry.attach(draftId);
  if (runtime === null) throw new Error("expected the draft's runtime");
  const attempt = runtime.startSubmission(
    {
      refKey: `draft:${draftId}`,
      activeItemId: `tab:draft:${draftId}`,
      focusedRefKey: `draft:${draftId}`,
      layoutRevision: "layout",
    },
    null,
  );
  if (attempt === null) throw new Error("expected a submission");
  runtime.markCreateStarted(attempt);
  markStartPageSending(draftId, task);
  useStagedSandboxStore.getState().clear(surfaceKey);
  return { runtime, attempt };
}

/** What the composer's actions leave behind a create whose answer was lost. */
export function loseStartPageAnswer(
  draftId: string,
  task: StartPageTask,
  content: JsonContent,
): void {
  useInitialChatHandoffStore.getState().register({
    hostId: task.hostId,
    userId: task.userId,
    epicId: task.epicId,
    chatId: task.chatId,
    content,
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: false,
    messageId: "message-1",
    clientActionId: "action-1",
    createdAt: 1,
    opening: {
      draftId,
      request: createEpicRequestSchemaV15.parse({
        epic: {
          id: task.epicId,
          title: "Task",
          initialUserPrompt: "fix the login bug",
          ticketCount: 0,
          specCount: 0,
          storyCount: 0,
          reviewCount: 0,
          status: "todo",
          createdAt: 1,
          updatedAt: 1,
          createdBy: task.userId,
          version: "2.0.0",
        },
        repoIdentifiers: [],
        workspaces: [],
      }),
      intent: null,
      committed: false,
    },
  });
}

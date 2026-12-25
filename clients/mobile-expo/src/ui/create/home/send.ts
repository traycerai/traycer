import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { NEW_TASK_PRESTART_TARGET } from "@/lib/epics/new-chat-prestart";
import { sameJsonContent } from "@/stores/home/landing-draft-content";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import type { ComputerClient } from "../../../client";
import type { Remote } from "../creation";
import { CreateRefused } from "../creation";
import {
  prepareLaunch,
  readLaunchWorkspace,
  releaseStaged,
  rememberLaunch,
  sendLaunch,
  type Launch,
} from "../launch";
import { holdLaunch, settleLaunch } from "./held";
import { isOnScreen, type Landed } from "./landed";
import type { PrestartSlot } from "./Prestart";
import { recordSetupTask } from "./setup-origin";

/**
 * Creates the task a draft describes. Null when the computer has not answered:
 * the launch is then held, and `retryLaunch` settles it. Throws when nothing
 * was made.
 */
export async function sendDraft(input: {
  /** The computer the app is connected to. */
  readonly computer: ComputerClient;
  /** The computer the task runs on. */
  readonly remote: Remote;
  readonly draftId: string;
  readonly teamId: string | null;
  readonly content: JsonContent;
  readonly typed: JsonContent;
  readonly settings: ChatRunSettings;
  /** What the next task starts with. */
  readonly remembered: ChatRunSettings;
  /** The agent started while the person was typing, or null. */
  readonly slot: PrestartSlot | null;
}): Promise<Landed | null> {
  const { remote, draftId, settings, slot } = input;
  const workspace = readLaunchWorkspace(remote.hostId, draftId);
  const early =
    workspace === null || slot === null
      ? null
      : slot.take(draftId, remote.hostId, {
          target: NEW_TASK_PRESTART_TARGET,
          settings,
          ...workspace,
        });
  try {
    const launch = prepareLaunch({ ...input, workspace, ids: early });
    return await settle(input.computer, remote, launch, false);
  } finally {
    early?.close();
  }
}

/** Sends a held launch again. Its text goes back to the draft when refused. */
export async function retryLaunch(
  computer: ComputerClient,
  remote: Remote,
  launch: Launch,
): Promise<Landed | null> {
  try {
    return await settle(computer, remote, launch, true);
  } catch (error) {
    if (error instanceof CreateRefused) {
      settleLaunch(launch.draftId);
      giveBack(launch);
    }
    throw error;
  }
}

async function settle(
  computer: ComputerClient,
  remote: Remote,
  launch: Launch,
  again: boolean,
): Promise<Landed | null> {
  const answer = await sendLaunch(remote, launch, again);
  if (answer.kind === "pending") {
    holdLaunch({ launch, message: answer.message });
    return null;
  }
  settleLaunch(launch.draftId);
  rememberLaunch(launch);
  const { remembered } = launch;
  const runs = useComposerRunSettingsStore.getState();
  runs.setEpicRunSettings(
    launch.task.id,
    launch.hostId,
    remembered,
    Date.now(),
  );
  runs.setGlobalRunSettings(launch.hostId, remembered, Date.now());
  releaseStaged(launch.draftId);
  const { draftId, hostId, task, chat } = launch;
  // Deleting the draft takes it off the screen.
  const watched = isOnScreen(draftId);
  const drafts = useLandingDraftStore.getState();
  const row = drafts.drafts.find((draft) => draft.id === draftId);
  if (row?.sandboxSetupOrigin !== undefined)
    recordSetupTask(computer, row.sandboxSetupOrigin, {
      hostId,
      epicId: task.id,
    });
  // A message changed since the press is the person's next one.
  if (
    row === undefined ||
    isEmptyLandingDraftContent(row.content) ||
    sameJsonContent(row.content, launch.typed)
  )
    drafts.deleteDraft(draftId);
  return { task, chat, hostId, watched };
}

function giveBack({ draftId, opening, typed }: Launch) {
  const store = useLandingDraftStore.getState();
  const row = store.drafts.find((draft) => draft.id === draftId);
  if (row !== undefined && isEmptyLandingDraftContent(row.content)) {
    store.setDraftContent(draftId, typed, null);
    return;
  }
  const shown = store.resumeDraftId;
  const id = store.createDraft(opening.settings);
  store.setDraftContent(id, typed, null);
  if (shown !== null) store.setActiveDraft(shown);
}

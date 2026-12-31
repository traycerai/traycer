import {
  afterChatTileComposing,
  readChatTileWord,
} from "@/components/chat/composer/composer-composition";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import { contentHasInput } from "@/lib/composer/composer-content";
import { handOverComposerFocus } from "@/lib/composer/composer-focus-handover";
import {
  draftOwnerLifetimeCurrent,
  subscribeDraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import {
  dropTypedCopy,
  saveTypedCopy,
} from "@/lib/sandboxes/opening-typed-copy";
import {
  returnedSandboxMessageLine,
  stoppedSandboxLine,
} from "@/lib/sandboxes/sandbox-strings";
import {
  useStagedSandboxStore,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import {
  selectDraftOpening,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  isOpenLandingDraft,
  landingDraftIsSaved,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { addTypedToChatDraft } from "@/stores/home/pending-task-stores";
import {
  changeStartPageOpening,
  dropStartPageOpening,
  keepStartPageOpening,
  readStartPageOpening,
  recordStartPageOpening,
  typedInStartPage,
  useOpeningSendStore,
  type StartPageOpening,
  type StartPageTask,
} from "@/stores/sandboxes/opening-send-store";

/**
 * A Send of the Start page's draft was pressed with no computer on. Where its
 * stage took the message, the Start page draws the chat from here on.
 */
export function openStartPageChat(
  sent: Pick<
    StartPageOpening,
    "draftId" | "content" | "settings" | "accountFollowsDefault"
  >,
): void {
  if (stageTaking(sent.draftId) === null) return;
  recordStartPageOpening({ ...sent, createdAt: Date.now() });
}

/** The create of the draft's task goes out. */
export function markStartPageSending(
  draftId: string,
  task: StartPageTask,
): void {
  if (readStartPageOpening(draftId)?.phase.kind !== "starting") return;
  changeStartPageOpening(draftId, { phase: { kind: "sending", task } });
}

/**
 * The draft's task exists: what was typed for the next message becomes its
 * chat's draft. Called before the task takes the Start page's place, which
 * takes the box away, and so with the word still being composed in it.
 */
export function deliverStartPageOpening(
  draftId: string,
  task: StartPageTask,
): void {
  readChatTileWord(draftId);
  const opening = readStartPageOpening(draftId);
  if (opening === null) return;
  const dropCopy = (): void => dropTypedCopy(opening);
  if (opening.typed === null) dropCopy();
  else addTypedToChatDraft(task, opening.typed, opening.selection, dropCopy);
  handOverComposerFocus(draftId, task.chatId);
  dropStartPageOpening(draftId);
}

/**
 * The draft is about to be copied, to a new window or under a new id, asked
 * before its first flush: a start still running here would send the message
 * and what was typed as one. `false` once the create is out, whose answer the
 * copy would never learn.
 */
export function endStartPageOpeningBeforeCopy(draftId: string): boolean {
  readChatTileWord(draftId);
  const opening = readStartPageOpening(draftId);
  if (opening === null) return true;
  const { kind } = opening.phase;
  if (kind === "sending" || kind === "unanswered") return false;
  // First, or the stage's end would read as an ending and add the text twice.
  dropStartPageOpening(draftId);
  if (kind === "ended") return true;
  const taking = stageTaking(draftId);
  if (taking !== null) {
    const { surfaceKey, stage } = taking;
    const stages = useStagedSandboxStore.getState();
    if (stage.phase === "handoff") stages.clear(surfaceKey);
    else stages.report(surfaceKey, { sendTaken: false });
  }
  addTypedToDraft(opening);
  return true;
}

/**
 * The draft goes on under the id `fork` gives it. Once the create is out, what
 * was typed waits for its answer: it is the chat's if the task exists, and the
 * new draft's if not. A start that ended goes along for its line above the
 * composer.
 */
export function forkWithStartPageOpening(
  draftId: string,
  fork: () => string | null,
): void {
  const opening = readStartPageOpening(draftId);
  const free = endStartPageOpeningBeforeCopy(draftId);
  const nextId = fork();
  if (opening?.phase.kind === "ended") {
    keepStartPageOpening({ ...opening, draftId: nextId ?? draftId });
    return;
  }
  if (!free && nextId !== null)
    changeStartPageOpening(draftId, { forkedTo: nextId });
}

/** Follows each Start page's first message from its stage to its task or back. */
export function followStartPageOpenings(): () => void {
  const stops = [
    useStagedSandboxStore.subscribe(endLeftStarts),
    draftRuntimeRegistry.onWorkSettled(settleSent),
    useInitialChatHandoffStore.subscribe(settleUnanswered),
    draftRuntimeRegistry.onBeforeClose(closeStartPageOpening),
    subscribeDraftOwnerLifetime(dropCleared),
  ];
  return () => stops.forEach((stop) => stop());
}

function openings(): ReadonlyArray<StartPageOpening> {
  return Object.values(useOpeningSendStore.getState().byDraftId);
}

/** The stage that has the draft's message, whichever surface it is on. */
function stageTaking(
  draftId: string,
): { readonly surfaceKey: string; readonly stage: StagedSandbox } | null {
  const { bySurface } = useStagedSandboxStore.getState();
  for (const [surfaceKey, stage] of Object.entries(bySurface))
    if (
      stage !== undefined &&
      stage.sendTaken &&
      stage.phase !== "staged" &&
      stage.ownerId === draftId
    )
      return { surfaceKey, stage };
  return null;
}

/** A start whose stage let go of the message: cancelled, stopped or rested. */
function endLeftStarts(): void {
  for (const { draftId, phase, stopped } of openings())
    if (phase.kind === "starting" && stageTaking(draftId) === null)
      endStartPageOpening(
        draftId,
        stopped === null
          ? returnedSandboxMessageLine(false)
          : stoppedSandboxLine(stopped, false),
      );
}

/** A create that ended here without its task: refused, or left without an answer. */
function settleSent(): void {
  for (const { draftId, phase } of openings()) {
    if (phase.kind !== "sending") continue;
    if (draftRuntimeRegistry.isSubmitting(draftId)) continue;
    const { task } = phase;
    if (answerOwed(draftId, task))
      changeStartPageOpening(draftId, { phase: { kind: "unanswered", task } });
    else settleAnswered(draftId, task);
  }
}

/** An answer that came late, whoever learned it. */
function settleUnanswered(): void {
  for (const { draftId, phase } of openings()) {
    if (phase.kind !== "unanswered") continue;
    const { task } = phase;
    if (!answerOwed(draftId, task)) settleAnswered(draftId, task);
  }
}

/** The task can exist although this window did not place it. */
function settleAnswered(draftId: string, task: StartPageTask): void {
  const row = selectInitialChatHandoff(
    useInitialChatHandoffStore.getState(),
    task,
  );
  if (row?.opening?.committed === true) deliverStartPageOpening(draftId, task);
  // The failure says its own reason.
  else endStartPageOpening(draftId, null);
}

function answerOwed(draftId: string, { userId }: StartPageTask): boolean {
  return (
    selectDraftOpening(
      useInitialChatHandoffStore.getState(),
      draftId,
      userId,
    ) !== null
  );
}

/** The message is the draft's again, with what was typed below it. */
function endStartPageOpening(draftId: string, line: string | null): void {
  // The box goes with it: a word being composed there is let finish.
  afterChatTileComposing(draftId, () => {
    const opening = readStartPageOpening(draftId);
    if (opening === null) return;
    // The composer takes its place, and the caret with it.
    handOverComposerFocus(draftId, draftId);
    if (
      !draftOwnerLifetimeCurrent(opening.drafts) ||
      !useLandingDraftStore
        .getState()
        .drafts.some(
          (draft) => draft.id === draftId && isOpenLandingDraft(draft),
        )
    )
      dropStartPageOpening(draftId);
    else
      changeStartPageOpening(draftId, {
        typed: null,
        selection: null,
        copy: null,
        phase: { kind: "ended", line },
      });
    addTypedToDraft(opening);
  });
}

/**
 * The draft's tab closes, and its start with it. Before its runtime does: what
 * was typed is written with the draft. A create that went out keeps its text
 * here, or the draft would survive holding a message its task has.
 */
function closeStartPageOpening(draftId: string): void {
  readChatTileWord(draftId);
  const opening = readStartPageOpening(draftId);
  const kind = opening?.phase.kind;
  if (opening === null || kind === "sending" || kind === "unanswered") return;
  dropStartPageOpening(draftId);
  addTypedToDraft(opening);
}

function dropCleared(): void {
  for (const { draftId, drafts } of openings())
    if (!draftOwnerLifetimeCurrent(drafts)) dropStartPageOpening(draftId);
}

/**
 * Through the draft's runtime, which a mounted composer follows. A
 * draft that is gone or takes no edit leaves the text in its own copy.
 */
function addTypedToDraft(opening: StartPageOpening): void {
  const { draftId, forkedTo, typed, drafts } = opening;
  if (!draftOwnerLifetimeCurrent(drafts)) return;
  if (typed === null || !contentHasInput(typed)) {
    dropTypedCopy(opening);
    return;
  }
  const runtime = draftRuntimeRegistry.getOrHydrate(forkedTo ?? draftId);
  if (runtime !== null) {
    const joined = appendBlocks(
      runtime.store.getState().content,
      typed.content ?? [],
    );
    runtime.recoverContent(joined);
    if (
      runtime.store.getState().content === joined &&
      landingDraftIsSaved(runtime.draftId)
    ) {
      dropTypedCopy(opening);
      return;
    }
  }
  saveTypedCopy(typedInStartPage(opening));
}

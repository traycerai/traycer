import { holdReservedChat } from "@/lib/composer/phone-stop-hold";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { EpicCreateIntentStep } from "@traycer/protocol/host/epic/unary-schemas";
import type { NewChatLaunch } from "@/lib/epics/new-chat-prestart";
import type { EpicExistenceVerdict } from "@/lib/epics/epic-existence-poll";
import { sameDraftHostContent } from "./landing-draft-content";
import type { EpicViewTab } from "@/stores/epics/canvas/types";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import type { SendableEpicCreate } from "@/lib/composer/message-files";
import { v4 as uuidv4 } from "uuid";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { createStore } from "zustand/vanilla";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { DraftSubmissionAttempt } from "./draft-runtime-registry";

export interface PendingTaskView {
  readonly content: JsonContent;
  readonly hostId: string;
  /** The send ended unsent: the draft is back, with the reason and Retry. */
  readonly failed: boolean;
  readonly imageError?: string;
  readonly deliveryError?: string;
}

/** The ids a Send's task is created and shown under. */
export interface TaskLaunchIds {
  readonly epicId: string;
  readonly chatId: string;
  readonly tabId: string;
  readonly messageId: string;
  readonly clientActionId: string;
}

/** As {@link TaskLaunchIds}, with the early agent's stream close. */
export interface TaskLaunch extends TaskLaunchIds {
  readonly close: () => void;
}

/**
 * The task a draft's Send opens, from the press until its create is answered
 * (`reserved`), then until its tab's own route is showing (`adopted`).
 */
export interface TaskReservation extends TaskLaunchIds {
  readonly draftId: string;
  readonly hostId: string;
  readonly userId: string | null;
  readonly state: "reserved" | "adopted";
}

/** A reserved task: its ids and the account and host its record is under. */
export interface ReservedTask {
  readonly ids: TaskLaunchIds;
  readonly hostId: string;
  readonly userId: string | null;
}

/**
 * What a reservation does to the app's stores. This module is loaded by the
 * draft runtime registry, which the image budget loads, so it imports no
 * store that registers an image root as it loads: its caller hands these in
 * (`pending-task-stores.ts`).
 */
export interface TaskReservationStores {
  /** Reserves the task's tab record, its names being made. */
  readonly reserveTab: (ids: TaskLaunchIds) => EpicViewTab;
  /**
   * Takes out what this window typed in the task meanwhile: its queue and
   * `held`, the box's text. A stored chat draft is not this window's and is
   * left alone. The record of a task that certainly does not exist is
   * withdrawn, with its names' marks; one that may exist keeps its record,
   * minus the queue.
   */
  readonly takeBack: (
    task: ReservedTask,
    taskMayExist: boolean,
    held: JsonContent | null,
  ) => JsonContent[];
  /**
   * Adds `typed`, held in the box until the answer, below the chat's draft.
   * A draft that could not be stored stays in the box, and the person is told.
   */
  readonly keepTyped: (
    task: ReservedTask,
    typed: JsonContent,
    selection: DraftSelection | null,
  ) => void;
  /**
   * Moves `task`'s queue to the task under `ids`, whose record is saved, and
   * withdraws `task`'s record and its names' marks.
   */
  readonly moveTask: (task: ReservedTask, ids: TaskLaunchIds) => void;
  readonly retireIssuedStop: (clientActionId: string) => void;
  /** Ends the window's "just sent" presentation of the task. */
  readonly retireOpening: (epicId: string) => void;
  readonly isTabOpen: (tabId: string) => boolean;
  /** Drops the reserved tab record unless it has been opened. */
  readonly releaseTab: (tab: EpicViewTab) => void;
}

/** What a press reserves: the destination and its first message's record. */
export interface TaskBeginInput {
  readonly stopDeadline?: number | null;
  /** The draft's document, as the attempt will carry it. */
  readonly content: JsonContent;
  readonly hostId: string;
  readonly account: AccountContext;
  readonly userId: string | null;
  readonly launch: NewChatLaunch;
  /** The early agent's ids for this launch, else fresh ones. */
  readonly takeLaunchIds: () => {
    readonly epicId: string;
    readonly chatId: string;
    readonly close: () => void;
  };
  /** Saves the first message's record under `ids`; `false` when it could not. */
  readonly saveHandoff: (ids: TaskLaunchIds) => boolean;
  readonly stores: TaskReservationStores;
}

/** Drafts whose Send is pending or ended unsent, for their task list row. */
export const pendingTasks = createStore<ReadonlyMap<string, PendingTask>>(
  () => new Map(),
);

/** Each draft's task reservation, by draft id. */
const taskReservations = createStore<ReadonlyMap<string, TaskReservation>>(
  () => new Map(),
);

function publishReservation(reservation: TaskReservation): void {
  taskReservations.setState(
    new Map(taskReservations.getState()).set(reservation.draftId, reservation),
    true,
  );
}

function forgetReservation(reservation: TaskReservation): void {
  const current = taskReservations.getState();
  if (current.get(reservation.draftId)?.tabId !== reservation.tabId) return;
  const next = new Map(current);
  next.delete(reservation.draftId);
  taskReservations.setState(next, true);
}

/** Each held tab record's release, by tab id, until it is released. */
const tabReleases = new Map<string, () => void>();

function releaseTab(stores: TaskReservationStores, tab: EpicViewTab): void {
  tabReleases.delete(tab.tabId);
  stores.releaseTab(tab);
}

/** Drops every reservation, with its tab record: the drafts are gone. */
export function clearTaskReservations(): void {
  const releases = [...tabReleases.values()];
  tabReleases.clear();
  for (const release of releases) release();
  heldTexts.clear();
  heldSelections.clear();
  taskReservations.setState(new Map(), true);
}

function reservationForTab(
  reservations: ReadonlyMap<string, TaskReservation>,
  tabId: string,
): TaskReservation | null {
  for (const reservation of reservations.values()) {
    if (reservation.tabId === tabId) return reservation;
  }
  return null;
}

/** The task the draft's pending Send shows in its tab, or `null`. */
export function useDraftTaskReservation(
  draftId: string | null,
): TaskReservation | null {
  return useStore(taskReservations, (reservations) => {
    if (draftId === null) return null;
    const reservation = reservations.get(draftId);
    return reservation?.state === "reserved" ? reservation : null;
  });
}

/** Every draft whose tab shows its pending task, by draft id. */
export function useDraftTaskReservations(): ReadonlyMap<
  string,
  TaskReservation
> {
  return useStore(taskReservations);
}

export function subscribeTaskReservations(listener: () => void): () => void {
  return taskReservations.subscribe(listener);
}

export function taskReservationsSnapshot(): ReadonlyMap<
  string,
  TaskReservation
> {
  return taskReservations.getState();
}

/** The Send that opened `tabId`, until its tab's own route shows it. */
export function useTaskReservationForTab(
  tabId: string | null,
): TaskReservation | null {
  return useStore(taskReservations, (reservations) =>
    tabId === null ? null : reservationForTab(reservations, tabId),
  );
}

/** The tab's own route shows it now: its Send's reservation is done. */
export function retireAdoptedTaskReservation(tabId: string): void {
  const reservation = reservationForTab(taskReservations.getState(), tabId);
  if (reservation?.state === "adopted") forgetReservation(reservation);
}

/**
 * Whether `epicId` is a task whose create this window sent and the host has
 * not answered yet. Until it has, the task does not exist on any host: nothing
 * names it to one.
 */
export function useTaskCreatePending(epicId: string | null): boolean {
  return useStore(taskReservations, (reservations) =>
    createPendingIn(reservations, epicId),
  );
}

/** {@link useTaskCreatePending} outside React. */
export function isTaskCreatePending(epicId: string): boolean {
  return createPendingIn(taskReservations.getState(), epicId);
}

function createPendingIn(
  reservations: ReadonlyMap<string, TaskReservation>,
  epicId: string | null,
): boolean {
  if (epicId === null) return false;
  for (const reservation of reservations.values()) {
    if (reservation.epicId === epicId && reservation.state === "reserved")
      return true;
  }
  return false;
}

/**
 * What each pending task's message box holds, by epic id, in this window's
 * memory only: nothing about the task is stored before its create is
 * answered. The answer makes it the chat's draft; a Send that ends without
 * the task returns it to the draft.
 */
const heldTexts = new Map<string, JsonContent>();

/** Keeps the box's text while the task's create is pending. */
export function holdPendingTaskText(
  epicId: string,
  content: JsonContent,
): void {
  if (isTaskCreatePending(epicId)) heldTexts.set(epicId, content);
}

/** The text a pending task's box holds, for a box that mounts meanwhile. */
export function pendingTaskText(epicId: string): JsonContent | null {
  return heldTexts.get(epicId) ?? null;
}

/** Where the caret is in each held text, by epic id, kept with the text. */
const heldSelections = new Map<string, DraftSelection>();

/** Keeps where the caret is in the box's text while the create is pending. */
export function holdPendingTaskSelection(
  epicId: string,
  selection: DraftSelection,
): void {
  if (isTaskCreatePending(epicId)) heldSelections.set(epicId, selection);
}

/** Where the caret was in `pendingTaskText`. */
export function pendingTaskSelection(epicId: string): DraftSelection | null {
  return heldSelections.get(epicId) ?? null;
}

function takeHeldText(epicId: string): JsonContent | null {
  const held = heldTexts.get(epicId) ?? null;
  heldTexts.delete(epicId);
  heldSelections.delete(epicId);
  return held;
}

/** Why the draft's last Send ended unsent, and what retrying it is called. */
export interface PendingTaskFailure {
  readonly message: string;
  readonly retryLabel: string;
}

const NO_PENDING_TASK = createStore<PendingTaskView | null>(() => null);

export function usePendingTaskFailure(
  task: PendingTask | null,
): PendingTaskFailure | null {
  return useStore(
    task?.view ?? NO_PENDING_TASK,
    useShallow((view): PendingTaskFailure | null =>
      view?.failed === true
        ? {
            message:
              view.imageError ??
              view.deliveryError ??
              "Couldn’t confirm delivery.",
            retryLabel:
              view.imageError === undefined ? "Retry" : "Retry upload",
          }
        : null,
    ),
  );
}

/** A create's destination and what it carried, to tell a retry of it. */
interface SentTask {
  readonly ids: TaskLaunchIds;
  readonly hostId: string;
  readonly content: JsonContent;
  readonly launch: NewChatLaunch;
}

interface HeldReservation extends ReservedTask, SentTask {
  readonly stopDeadline: number | null;
  readonly tab: EpicViewTab;
  readonly close: () => void;
  readonly saveHandoff: (ids: TaskLaunchIds) => boolean;
  readonly stores: TaskReservationStores;
}

function sameSentTask(
  sent: SentTask,
  hostId: string,
  content: JsonContent,
  launch: NewChatLaunch,
): boolean {
  return (
    sent.hostId === hostId &&
    sameDraftHostContent(sent.content, content) &&
    jsonValuesEqual(sent.launch, launch)
  );
}

function freshTaskIds(
  taken: { readonly epicId: string; readonly chatId: string } | null,
): TaskLaunchIds {
  return {
    epicId: taken?.epicId ?? uuidv4(),
    chatId: taken?.chatId ?? uuidv4(),
    tabId: uuidv4(),
    messageId: uuidv4(),
    clientActionId: uuidv4(),
  };
}

/**
 * The tab shows its task from the press, before a host has a record to
 * subscribe to. Keep the original draft and its writer alive until guarded
 * consumption. A new runtime (including after an account change) inherits
 * nothing.
 */
export class PendingTask {
  readonly view = createStore<PendingTaskView | null>(() => null);
  private attempt: DraftSubmissionAttempt | null = null;
  private reservation: HeldReservation | null = null;
  private retryStop: ((ids: TaskLaunchIds | null) => void) | null = null;

  holdRetryStop(
    actionId: string,
    settle: (ids: TaskLaunchIds | null) => void,
  ): boolean {
    if (
      !this.sharesIssuedRecord() ||
      this.reservation?.ids.clientActionId !== actionId ||
      this.attempt?.createStarted
    )
      return false;
    this.retryStop = settle;
    return true;
  }

  private settleRetryStop(ids: TaskLaunchIds | null): void {
    const settle = this.retryStop;
    this.retryStop = null;
    settle?.(ids);
  }
  /** Whether the draft's tab shows the reserved task; not once it closed. */
  private shown = false;
  private billing: AccountContext | null = null;
  private issued:
    | (SentTask & {
        readonly request: SendableEpicCreate;
        readonly check: () => Promise<EpicExistenceVerdict>;
      })
    | null = null;
  /** The last task whose create certainly made nothing, its ids free again. */
  private unmade: SentTask | null = null;
  /** The attempt whose create certainly made nothing, with what it sent. */
  private nothingMade: {
    readonly attempt: DraftSubmissionAttempt;
    readonly sent: SentTask | null;
  } | null = null;
  private retryPress: (() => void) | null = null;

  constructor(
    private readonly draftId: string,
    private readonly restoreText: (paragraphs: JsonContent[]) => void,
  ) {}

  private hide(): void {
    if (pendingTasks.getState().get(this.draftId) === this) {
      const next = new Map(pendingTasks.getState());
      next.delete(this.draftId);
      pendingTasks.setState(next, true);
    }
    this.view.setState(null, true);
  }

  private publication(
    reservation: HeldReservation,
    state: TaskReservation["state"],
  ): TaskReservation {
    return {
      ...reservation.ids,
      draftId: this.draftId,
      hostId: reservation.hostId,
      userId: reservation.userId,
      state,
    };
  }

  private hold(reservation: HeldReservation): void {
    const { stores, tab } = reservation;
    tabReleases.set(tab.tabId, () => {
      stores.releaseTab(tab);
    });
    this.reservation = reservation;
    if (this.shown)
      publishReservation(this.publication(reservation, "reserved"));
  }

  /** Stops showing `reservation`'s tab, keeping nothing of it in the canvas. */
  private unshow(reservation: HeldReservation): void {
    releaseTab(reservation.stores, reservation.tab);
    forgetReservation(this.publication(reservation, "reserved"));
  }

  registerRetry(retry: () => void): () => void {
    this.retryPress = retry;
    return () => {
      if (this.retryPress === retry) this.retryPress = null;
    };
  }

  settleOpening(epicId: string, unsent: JsonContent[]): void {
    if (this.issued?.ids.epicId === epicId) {
      this.issued = null;
      this.dismiss();
    }
    if (unsent.length > 0) this.restoreText(unsent);
  }

  retry(): void {
    if (this.view.getState()?.failed !== true) return;
    if (this.retryPress === null) this.dismiss();
    else this.retryPress();
  }

  /** Clears an unsent Send's reason; the draft already holds everything. */
  dismiss(): void {
    if (this.view.getState()?.failed === true) this.hide();
  }

  /**
   * The press: fixes the task's ids, saves its first message's record and
   * reserves its tab, so the tab shows the task from this frame. `false`, with
   * nothing reserved, when the record could not be saved.
   */
  begin(input: TaskBeginInput): boolean {
    if (this.view.getState()?.failed === false) return false;
    // The same message to the same place as a create whose answer was lost
    // is that create again, and one that certainly made nothing is free to
    // be sent again: either keeps its ids. Anything else gets new ones, and
    // a lost create is looked up before this one goes out.
    const again = [this.issued, this.unmade].find(
      (sent) =>
        sent !== null &&
        sameSentTask(sent, input.hostId, input.content, input.launch),
    );
    const taken = again === undefined ? input.takeLaunchIds() : null;
    const ids = again?.ids ?? freshTaskIds(taken);
    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      taken?.close();
    };
    if (!input.saveHandoff(ids)) {
      close();
      return false;
    }
    const stopDeadline = input.stopDeadline ?? null;
    holdReservedChat(ids.chatId, stopDeadline);
    this.unmade = null;
    this.nothingMade = null;
    this.shown = true;
    this.hold({
      ids,
      stopDeadline,
      hostId: input.hostId,
      userId: input.userId,
      content: input.content,
      launch: input.launch,
      tab: input.stores.reserveTab(ids),
      close,
      saveHandoff: input.saveHandoff,
      stores: input.stores,
    });
    this.billing = input.account;
    this.view.setState(
      { content: input.content, hostId: input.hostId, failed: false },
      true,
    );
    pendingTasks.setState(
      new Map(pendingTasks.getState()).set(this.draftId, this),
      true,
    );
    return true;
  }

  /**
   * Before the create goes out, settles a create whose answer was lost: one
   * this attempt does not repeat exactly, as it now stands, is looked up.
   */
  reconcile(
    attempt: DraftSubmissionAttempt,
    launch: NewChatLaunch,
  ): Promise<boolean> | null {
    const issued = this.issued;
    const reservation = this.reservation;
    if (issued === null || this.attempt !== attempt || reservation === null)
      return null;
    if (
      issued.ids === reservation.ids &&
      sameSentTask(issued, reservation.hostId, attempt.content, launch)
    )
      return null;

    // A late launch change can leave the edit under the old ids until
    // the lookup answers. Its Stop must never join the original on error.
    if (issued.ids === reservation.ids)
      this.reservation = { ...reservation, launch };
    return issued.check().then((outcome) => {
      if (this.attempt !== attempt || this.issued !== issued) return false;
      if (outcome === "unknown") {
        this.view.setState({
          deliveryError:
            "Couldn’t check the previous task. Reconnect to its computer and retry.",
        });
        return false;
      }
      this.issued = null;
      // The draft changed since the press took the lost create's ids.
      const underLostIds = this.reservation?.ids === issued.ids;
      if (outcome === "absent") {
        // The old chat cannot appear, even if saving the edit's new IDs fails.
        reservation.stores.retireIssuedStop(issued.ids.clientActionId);
        return !underLostIds || this.moveToFreshIds();
      }
      // The original is open in another tab. The edited draft stays unsent.
      this.giveBack(underLostIds);
      this.hide();
      return false;
    });
  }

  /**
   * The lost create made nothing, and this attempt carries something else:
   * it goes out under new ids, with what was typed in the task meanwhile.
   */
  private moveToFreshIds(): boolean {
    const from = this.reservation;
    if (from === null) return false;
    const ids = freshTaskIds(null);
    if (!from.saveHandoff(ids)) return false;
    holdReservedChat(ids.chatId, from.stopDeadline);
    from.stores.moveTask(from, ids);
    this.settleRetryStop(ids);
    const selection = pendingTaskSelection(from.ids.epicId);
    const held = takeHeldText(from.ids.epicId);
    if (held !== null) heldTexts.set(ids.epicId, held);
    if (selection !== null) heldSelections.set(ids.epicId, selection);
    this.unshow(from);
    this.hold({ ...from, ids, tab: from.stores.reserveTab(ids) });
    return true;
  }

  billingFor(
    attempt: DraftSubmissionAttempt,
    current: AccountContext,
  ): AccountContext {
    if (this.attempt !== attempt) return current;
    return (
      this.issued?.request.chat?.initialMessage?.accountContext ??
      this.billing ??
      current
    );
  }

  // Reuse the original wire fields, including timestamps, while each attempt
  // still owns its own request lifetime, admission checks and deadline.
  request(
    attempt: DraftSubmissionAttempt,
    request: SendableEpicCreate,
    launch: NewChatLaunch,
    check: () => Promise<EpicExistenceVerdict>,
  ): SendableEpicCreate {
    const view = this.view.getState();
    const reservation = this.reservation;
    if (this.attempt !== attempt || view === null || reservation === null)
      return request;
    this.issued ??= {
      request,
      launch,
      check,
      content: attempt.content,
      hostId: view.hostId,
      ids: reservation.ids,
    };
    this.settleRetryStop(reservation.ids);
    return this.issued.request;
  }

  attach(attempt: DraftSubmissionAttempt, hostId: string): void {
    const view = this.view.getState();
    if (view === null || view.failed || view.hostId !== hostId) return;
    this.attempt = attempt;
    this.view.setState({ content: attempt.content });
  }

  /** The press's ids for its attempt, else `create`'s. */
  launch(
    attempt: DraftSubmissionAttempt,
    create: () => TaskLaunch,
  ): TaskLaunch {
    const reservation = this.reservation;
    if (this.attempt !== attempt || reservation === null) return create();
    return { ...reservation.ids, close: reservation.close };
  }

  missingImages(
    attempt: DraftSubmissionAttempt,
    hashes: readonly string[],
  ): void {
    if (this.attempt !== attempt) return;
    const index = collectImageAtoms(attempt.content).findIndex(
      (atom) => atom.hash === hashes[0],
    );
    const imageError =
      hashes.length === 1 && index >= 0
        ? `Image ${String(index + 1)} couldn’t upload.`
        : "Some images couldn’t upload.";
    this.view.setState({ imageError });
  }

  /** The Send stopped before its create, for the files attached to it. */
  filesStopped(attempt: DraftSubmissionAttempt, message: string): void {
    if (this.attempt !== attempt) return;
    this.view.setState({ deliveryError: message });
  }

  // Attachment preparation precedes reconciliation. Only an exact repeat can
  // pass its press to the unanswered create under these provisional ids.
  private keepIssuedStop(attempt: DraftSubmissionAttempt): void {
    const { issued, reservation } = this;
    if (
      this.retryStop &&
      issued &&
      reservation?.ids === issued.ids &&
      sameSentTask(
        issued,
        reservation.hostId,
        attempt.content,
        reservation.launch,
      )
    )
      this.settleRetryStop(issued.ids);
  }

  /**
   * The create certainly made nothing: the host refused it, or a lookup
   * found no task.
   */
  madeNothing(attempt: DraftSubmissionAttempt): void {
    if (this.attempt !== attempt) return;
    this.nothingMade = { attempt, sent: this.issued };
    this.issued = null;
  }

  /**
   * The host accepted a durable create intent that is still waiting on a
   * service, commit, or sign-in: keep the issued IDs and request intact for
   * Retry without marking anything unmade.
   */
  pendingIntent(attempt: DraftSubmissionAttempt, message: string): void {
    if (this.attempt !== attempt) return;
    this.view.setState({ deliveryError: message });
  }

  /**
   * A durable create intent ended before committing a task and chat
   * (`task-refused` or `abandoned`): nothing exists under these IDs.
   */
  terminalIntentFailure(
    attempt: DraftSubmissionAttempt,
    step: Extract<EpicCreateIntentStep, { kind: "task-refused" | "abandoned" }>,
  ): void {
    if (this.attempt !== attempt) return;
    this.madeNothing(attempt);
    this.view.setState({ deliveryError: step.message });
  }

  /** `message` is the host's own refusal, where it gave one. */
  refused(
    attempt: DraftSubmissionAttempt,
    kind: string,
    message: string | null,
  ): void {
    if (this.attempt !== attempt) return;
    if (kind === "mismatch") {
      // These IDs belong to the original. Return follow-ups without making
      // the edited request eligible for Retry or another automatic handoff.
      this.issued = null;
      this.giveBack(false);
      this.unmade = null;
      this.hide();
      return;
    }
    this.madeNothing(attempt);
    if (kind === "missing-attachment-bytes")
      this.view.setState({ imageError: "Couldn’t deliver the images." });
    else if (message !== null) this.view.setState({ deliveryError: message });
  }

  finish(attempt: DraftSubmissionAttempt): void {
    if (this.attempt !== attempt) return;
    if (!attempt.abortController.signal.aborted) this.keepIssuedStop(attempt);
    this.attempt = null;
    if (this.view.getState() === null) return;
    if (attempt.abortController.signal.aborted && !attempt.createStarted) {
      this.edit();
      return;
    }
    this.giveBack(
      (attempt.createStarted && this.nothingMade?.attempt !== attempt) ||
        this.sharesIssuedRecord(),
    );
    this.view.setState({ failed: true });
  }

  cancelAdmission(): void {
    if (this.attempt === null && this.view.getState()?.failed === false)
      this.edit();
  }

  /** Returns everything to the draft and closes the task, unsent. */
  edit(): void {
    if (this.view.getState() === null) return;
    this.giveBack(this.sharesIssuedRecord());
    this.hide();
  }

  /** A Retry under a lost create's ids shares that create's record. */
  private sharesIssuedRecord(): boolean {
    return this.issued !== null && this.reservation?.ids === this.issued.ids;
  }

  /**
   * The draft's tab closed while its create is out: the tab no longer shows
   * the task, and reopening the draft shows the draft. The create's answer
   * still places the task, and its failure still returns what was typed. Once
   * the create is answered, the draft closes because its task takes its
   * place, and the tab goes on showing the task.
   */
  detach(attempt: DraftSubmissionAttempt): void {
    const reservation = this.reservation;
    if (this.attempt !== attempt || reservation === null || !this.shown) return;
    this.shown = false;
    reservation.stores.retireOpening(reservation.ids.epicId);
    this.unshow(reservation);
  }

  /**
   * The Send ends without its task: its tab shows the draft again, holding
   * what was typed in the task meanwhile. When the task may exist (a create
   * went out and was not refused) its record stays, minus the queue; when it
   * certainly does not, the record goes and its ids are free for a retry.
   */
  private giveBack(taskMayExist: boolean): void {
    const reservation = this.reservation;
    if (reservation === null) return;
    this.settleRetryStop(null);
    this.reservation = null;
    this.shown = false;
    let paragraphs: JsonContent[] = [];
    try {
      paragraphs = reservation.stores.takeBack(
        reservation,
        taskMayExist,
        takeHeldText(reservation.ids.epicId),
      );
    } finally {
      reservation.close();
      this.unshow(reservation);
    }
    // A retry takes these ids again when it repeats what went out, else what
    // the attempt carried.
    if (!taskMayExist)
      this.unmade = this.nothingMade?.sent ?? {
        ...reservation,
        content: this.view.getState()?.content ?? reservation.content,
      };
    // Edit hands the words back to the saved draft. They must survive a
    // close, and must never be queued automatically on a different computer.
    if (paragraphs.length > 0) this.restoreText(paragraphs);
  }

  /**
   * The create was answered: its placement takes the reserved record, which
   * is returned with the ids, or `null` when this attempt shows none.
   */
  landed(
    attempt: DraftSubmissionAttempt,
  ): { readonly ids: TaskLaunchIds; readonly tab: EpicViewTab } | null {
    if (this.attempt !== attempt) return null;
    this.attempt = null;
    this.issued = null;
    this.unmade = null;
    this.nothingMade = null;
    this.billing = null;
    const reservation = this.reservation;
    this.hide();
    return reservation === null || !this.shown
      ? null
      : { ids: reservation.ids, tab: reservation.tab };
  }

  /**
   * After the answered create was placed: a reserved record that was opened
   * stays the task's tab until its route shows it, and one that was not is
   * dropped, its task opened elsewhere.
   */
  settleLanded(): void {
    const reservation = this.reservation;
    if (reservation === null) return;
    this.reservation = null;
    const shown = this.shown;
    this.shown = false;
    reservation.close();
    const selection = pendingTaskSelection(reservation.ids.epicId);
    const typed = takeHeldText(reservation.ids.epicId);
    try {
      // The stored row includes the caret before any mounted box sees it.
      if (typed !== null)
        reservation.stores.keepTyped(reservation, typed, selection);
    } finally {
      if (shown && reservation.stores.isTabOpen(reservation.ids.tabId)) {
        try {
          publishReservation(this.publication(reservation, "adopted"));
        } finally {
          releaseTab(reservation.stores, reservation.tab);
        }
      } else {
        this.unshow(reservation);
      }
    }
  }
}

/** Until reconciliation, a second press can still move to another task. */
export function deferRetryStop(
  actionId: string,
  settle: (ids: TaskLaunchIds | null) => void,
): boolean {
  for (const task of pendingTasks.getState().values())
    if (task.holdRetryStop(actionId, settle)) return true;
  return false;
}

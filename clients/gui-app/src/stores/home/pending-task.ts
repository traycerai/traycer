import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { NewChatLaunch } from "@/lib/epics/new-chat-prestart";
import type { EpicExistenceVerdict } from "@/lib/epics/epic-existence-poll";
import type { HostRpcRegistry } from "@/lib/host";
import { sameDraftHostContent } from "./landing-draft-content";
import type { EpicViewTab } from "@/stores/epics/canvas/types";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { v4 as uuidv4 } from "uuid";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { createStore } from "zustand/vanilla";
import type { JsonContent } from "@traycer/protocol/common/registry";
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

type CreateRequest = RequestOfMethod<HostRpcRegistry, "epic.create">;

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
   * Takes out what was typed in the task meanwhile, queued or not. A record
   * whose create never went out is withdrawn, with its names' marks.
   */
  readonly takeBack: (task: ReservedTask, createSent: boolean) => JsonContent[];
  readonly isTabOpen: (tabId: string) => boolean;
  /** Drops the reserved tab record unless it has been opened. */
  readonly releaseTab: (tab: EpicViewTab) => void;
}

/** What a press reserves: the destination and its first message's record. */
export interface TaskBeginInput {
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
 * not answered yet. Until it has, only the chat's message box takes input.
 */
export function useTaskCreatePending(epicId: string | null): boolean {
  return useStore(taskReservations, (reservations) => {
    if (epicId === null) return false;
    for (const reservation of reservations.values()) {
      if (reservation.epicId === epicId && reservation.state === "reserved")
        return true;
    }
    return false;
  });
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

interface HeldReservation extends ReservedTask {
  readonly tab: EpicViewTab;
  readonly close: () => void;
  readonly stores: TaskReservationStores;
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
  private billing: AccountContext | null = null;
  private issued: {
    readonly request: CreateRequest;
    readonly check: () => Promise<EpicExistenceVerdict>;
    readonly launch: NewChatLaunch;
    readonly content: JsonContent;
    readonly hostId: string;
    readonly ids: TaskLaunchIds;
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

  registerRetry(retry: () => void): () => void {
    this.retryPress = retry;
    return () => {
      if (this.retryPress === retry) this.retryPress = null;
    };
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
    const issued = this.issued;
    // The same message to the same place as a create whose answer was lost
    // is that create again, so it keeps its ids. Anything else gets new
    // ones, and the lost create is looked up before this one goes out.
    const reuse =
      issued !== null &&
      issued.hostId === input.hostId &&
      sameDraftHostContent(issued.content, input.content) &&
      jsonValuesEqual(issued.launch, input.launch);
    const taken = reuse ? null : input.takeLaunchIds();
    const ids: TaskLaunchIds = reuse
      ? issued.ids
      : {
          epicId: taken?.epicId ?? uuidv4(),
          chatId: taken?.chatId ?? uuidv4(),
          tabId: uuidv4(),
          messageId: uuidv4(),
          clientActionId: uuidv4(),
        };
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
    const { stores } = input;
    const tab = stores.reserveTab(ids);
    tabReleases.set(tab.tabId, () => {
      stores.releaseTab(tab);
    });
    this.reservation = {
      ids,
      hostId: input.hostId,
      userId: input.userId,
      tab,
      close,
      stores,
    };
    publishReservation({
      ...ids,
      draftId: this.draftId,
      hostId: input.hostId,
      userId: input.userId,
      state: "reserved",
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

  /** Before sending under new ids, settle any create whose answer was lost. */
  reconcile(attempt: DraftSubmissionAttempt): Promise<boolean> | null {
    const issued = this.issued;
    const reservation = this.reservation;
    if (issued === null || this.attempt !== attempt || reservation === null)
      return null;
    if (issued.ids === reservation.ids) return null;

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
      if (outcome === "absent") return true;
      // The original is open in another tab. The edited draft stays unsent.
      this.edit();
      return false;
    });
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
    request: CreateRequest,
    launch: NewChatLaunch,
    check: () => Promise<EpicExistenceVerdict>,
  ): CreateRequest {
    const view = this.view.getState();
    const reservation = this.reservation;
    if (this.attempt !== attempt || view === null || reservation === null)
      return request;
    this.issued ??= {
      request,
      launch,
      check,
      content: view.content,
      hostId: view.hostId,
      ids: reservation.ids,
    };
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

  refused(attempt: DraftSubmissionAttempt, kind: string): void {
    if (this.attempt !== attempt) return;
    this.issued = null;
    if (kind === "missing-attachment-bytes")
      this.view.setState({ imageError: "Couldn’t deliver the images." });
  }

  finish(attempt: DraftSubmissionAttempt): void {
    if (this.attempt !== attempt) return;
    this.attempt = null;
    if (this.view.getState() === null) return;
    if (attempt.abortController.signal.aborted) {
      this.edit();
      return;
    }
    this.giveBack(attempt.createStarted);
    this.view.setState({ failed: true });
  }

  cancelAdmission(): void {
    if (this.attempt === null && this.view.getState()?.failed === false)
      this.edit();
  }

  /** Returns everything to the draft and closes the task, unsent. */
  edit(): void {
    if (this.view.getState() === null) return;
    this.giveBack(false);
    this.hide();
  }

  /**
   * The Send ends without its task: its tab shows the draft again, holding
   * what was typed in the task meanwhile. A record whose create never went
   * out is withdrawn; one sent keeps its outcome, minus the queue.
   */
  private giveBack(createSent: boolean): void {
    const reservation = this.reservation;
    if (reservation === null) return;
    this.reservation = null;
    const { ids } = reservation;
    let paragraphs: JsonContent[] = [];
    try {
      paragraphs = reservation.stores.takeBack(reservation, createSent);
    } finally {
      reservation.close();
      releaseTab(reservation.stores, reservation.tab);
      forgetReservation({
        ...ids,
        draftId: this.draftId,
        hostId: reservation.hostId,
        userId: reservation.userId,
        state: "reserved",
      });
    }
    // Edit hands the words back to the saved draft. They must survive a
    // close, and must never be queued automatically on a different computer.
    if (paragraphs.length > 0) this.restoreText(paragraphs);
  }

  /**
   * The create was answered: its placement takes the reserved record, which
   * is returned with the ids, or `null` when this attempt reserved none.
   */
  landed(
    attempt: DraftSubmissionAttempt,
  ): { readonly ids: TaskLaunchIds; readonly tab: EpicViewTab } | null {
    if (this.attempt !== attempt) return null;
    this.attempt = null;
    this.issued = null;
    this.billing = null;
    const reservation = this.reservation;
    this.hide();
    return reservation === null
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
    reservation.close();
    const opened = reservation.stores.isTabOpen(reservation.ids.tabId);
    const record: TaskReservation = {
      ...reservation.ids,
      draftId: this.draftId,
      hostId: reservation.hostId,
      userId: reservation.userId,
      state: "adopted",
    };
    if (opened) publishReservation(record);
    else forgetReservation(record);
    releaseTab(reservation.stores, reservation.tab);
  }
}

import type { OpenEpicState, OpenEpicStoreHandle } from "./store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  useMoveActivities,
  moveSilenceDeadline,
  type DisplayedMove,
} from "@/stores/settings/move-activity";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatCloseEvidence, isTaskRefusal } from "./task-access";

type Answer = "waiting" | "refused" | "ready";
interface Observation {
  readonly move: DisplayedMove;
  readonly returningFromRefusal: boolean;
  readonly answer: Answer;
}

function hasTaskSnapshot(state: OpenEpicState) {
  return (
    state.hasCurrentStatusSnapshot &&
    state.snapshotLoaded &&
    !state.accessLost &&
    state.hostTransportStatus === "open"
  );
}

// A task can stay connected for the entire move. Ask for a fresh snapshot
// even then, unless the new place has already refused the task.
class TaskMove {
  private readonly listeners = new Set<() => void>();
  private stop: (() => void) | null = null;
  private current: Observation | null = null;
  private requested = false;
  constructor(private readonly handle: OpenEpicStoreHandle) {}
  read = () => this.current;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (!this.stop) {
      const offMove = useMoveActivities.subscribe((entries, previous) => {
        const start = this.current;
        this.update();
        if (
          start?.move.committed &&
          previous.has(start.move.attemptId) &&
          !entries.has(start.move.attemptId) &&
          this.current?.move.attemptId === start.move.attemptId
        )
          this.ask();
      });
      const offViewer = useAuthStore.subscribe(this.update);
      const offTask = this.handle.store.subscribe((state, previous) => {
        if (!this.current) return;
        if (hasTaskSnapshot(state) && !hasTaskSnapshot(previous)) {
          if (this.requested || this.current.answer === "refused")
            this.answer("ready");
          return;
        }
        const error = state.snapshotFetchError;
        if (state.accessLost && !previous.accessLost) this.refuse();
        else if (error && error !== previous.snapshotFetchError) {
          if (isTaskRefusal(error.code) || error.rejectedAfterAdmission)
            this.refuse();
          else if (
            error.code !== "UNAUTHORIZED" &&
            this.requested &&
            this.current.answer === "waiting"
          )
            this.answer("ready");
        }
      });
      this.stop = () => {
        offMove();
        offViewer();
        offTask();
      };
      this.update();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.stop?.();
        this.stop = null;
        this.current = null;
      }
    };
  };

  private accessDeadline() {
    const observation = this.current;
    if (!observation || observation.answer === "ready") return 0;
    if (observation.answer === "refused") return Infinity;
    return moveSilenceDeadline(observation.move);
  }

  ownsAccess() {
    return this.accessDeadline() > Date.now();
  }

  // A quiet task produces no store change at the deadline. Release the
  // coordinator on the same clock as the surface offering Retry.
  watchAccess(changed: (held: boolean) => void) {
    let timer: number | undefined;
    let held = false;
    const update = () => {
      window.clearTimeout(timer);
      const remaining = this.accessDeadline() - Date.now();
      if (remaining > 0 && Number.isFinite(remaining))
        timer = window.setTimeout(update, remaining);
      if (held === remaining > 0) return;
      held = remaining > 0;
      changed(held);
    };
    const unsubscribe = this.subscribe(update);
    update();
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }

  ask() {
    if (this.current?.answer !== "waiting") return;
    this.requested = true;
    this.handle.requestFreshSnapshot();
  }

  private answer(answer: "refused" | "ready") {
    if (!this.current || this.current.answer === answer) return;
    this.requested = false;
    this.publish({ ...this.current, answer });
  }

  // A task-wide refusal can reach a chat first. A chat's own transcript
  // readiness belongs only to that pane.
  watchChat(chat: ChatSessionStoreHandle) {
    return chat.store.subscribe((state, previous) => {
      if (
        state.fatalClose !== previous.fatalClose &&
        state.fatalClose &&
        (isTaskRefusal(state.fatalClose.code) ||
          chatCloseEvidence(state.fatalClose)?.rejectedAfterAdmission)
      )
        this.refuse();
    });
  }

  private publish(next: Observation | null) {
    if (this.current === next) return;
    this.current = next;
    for (const listener of this.listeners) listener();
  }

  private refuse() {
    if (this.current?.answer === "waiting" && this.current.move.committed)
      this.answer("refused");
  }

  private start(move: DisplayedMove): Observation {
    const state = this.handle.store.getState();
    this.requested = false;
    const returningFromRefusal =
      this.current?.answer === "refused" ||
      state.accessLost ||
      (state.snapshotFetchError !== null &&
        isTaskRefusal(state.snapshotFetchError.code));
    return {
      move,
      returningFromRefusal,
      answer: "waiting",
    };
  }

  private update = () => {
    const viewer = useAuthStore.getState().contextMetadata?.userId;
    const active = Array.from(useMoveActivities.getState().values()).find(
      (move) =>
        move.userId === viewer &&
        move.hostId === this.handle.hostId &&
        !move.stopped &&
        !move.silent,
    );
    const last = this.current;
    if (active && active.attemptId !== last?.move.attemptId)
      return this.publish(this.start(active));
    if (!last) return;
    const move = active ?? last.move;
    if (viewer !== move.userId || (!active && !move.committed))
      return this.publish(null);
    if (move !== last.move) this.publish({ ...last, move });
  };
}

const observations = new WeakMap<OpenEpicStoreHandle, TaskMove>();
export function taskMoveFor(handle: OpenEpicStoreHandle) {
  let item = observations.get(handle);
  if (!item) {
    item = new TaskMove(handle);
    observations.set(handle, item);
  }
  return item;
}

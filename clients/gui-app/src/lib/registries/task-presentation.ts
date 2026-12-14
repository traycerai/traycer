import { createContext } from "react";
import { taskOpenStage } from "@/lib/perf/task-open";
import { v4 as uuid } from "uuid";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { OpenViewClient } from "@traycer-clients/shared/host-transport/open-view-client";
import { bindTaskOpening } from "@traycer-clients/shared/replica-runtime/worker/task-opening";
import type {
  OpenViewConfirmation,
  OpenViewServerFrame,
} from "@traycer/protocol/host/open-view";
import type { AttributableDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";

const windowId = uuid();
let generation = 0;

export function nextOpeningGeneration() {
  return ++generation;
}

type Grant = Extract<OpenViewServerFrame, { kind: "granted" }>;
export interface TaskPresentation {
  readonly status:
    | "checking"
    | "granted"
    | "withdrawn"
    | "unavailable"
    | "unsupported";
  readonly grant: Grant | null;
  readonly confirmation: OpenViewConfirmation | null;
  readonly ready: boolean;
  readonly task: TaskAdmission;
}

// undefined outside a task consumer. null while waiting for placement or ownership.
export const TaskPresentationContext = createContext<
  TaskPresentation | null | undefined
>(undefined);
type Client = AttributableDurableStreamTransport["wsStreamClient"];

const withdrawals = new Set<(epicId: string) => void>();
export function subscribeTaskWithdrawal(listener: (epicId: string) => void) {
  withdrawals.add(listener);
  return () => withdrawals.delete(listener);
}

/** The selected task owns a single control channel for its existing worker
 * lanes. A resource never borrows that decision for its own contents. */
export class TaskAdmission {
  readonly windowId = windowId;
  readonly generation = nextOpeningGeneration();
  readonly opening: OpenViewClient;
  readonly client: Client;
  private readonly lifetime = new AbortController();
  readonly signal = this.lifetime.signal;
  private readonly timeout: number;
  private readonly detachClient: () => void;
  private detachLanes: (() => void) | null = null;
  private applied: string | null = null;
  private barrier: OpenViewConfirmation | null = null;
  private acknowledged = false;
  presentation: TaskPresentation = {
    status: "checking",
    grant: null,
    confirmation: null,
    ready: false,
    task: this,
  };

  private readonly epicId: string;
  readonly hostId: string;
  readonly userId: string | null;
  private transport: AttributableDurableStreamTransport | null;
  private readonly changed: () => void;

  constructor(options: {
    readonly epicId: string;
    readonly hostId: string;
    readonly userId: string | null;
    readonly transport: AttributableDurableStreamTransport | null;
    readonly retained: Client | null;
    readonly changed: () => void;
  }) {
    const { epicId, hostId, transport, retained } = options;
    this.epicId = epicId;
    this.hostId = hostId;
    this.userId = options.userId;
    this.transport = transport;
    this.changed = options.changed;
    const client = transport?.wsStreamClient ?? retained;
    if (!client) throw new Error("Task transport unavailable");
    this.client = client;
    this.timeout = window.setTimeout(
      () => this.fail("unavailable"),
      ESTABLISHING_DEADLINE_MS,
    );
    this.detachClient = client.onClosed(() => this.fail("unavailable"));
    taskOpenStage(epicId, "task-request");
    this.opening = new OpenViewClient({
      client,
      request: {
        epicId,
        environmentId: null,
        home: { kind: "resolve" },
        hostId: hostId === POOL_HOST_ID ? null : hostId,
        windowId: this.windowId,
        paneId: "task",
        generation: this.generation,
        resource: { kind: "task" },
        preview: null,
      },
      onClose: (reason) =>
        this.fail(reason === "terminalEnded" ? "unavailable" : reason),
      onEvent: (event) => {
        if (this.signal.aborted) return;
        switch (event.kind) {
          case "granted":
            if (this.presentation.grant !== null) return;
            taskOpenStage(epicId, "task-role");
            try {
              this.detachLanes = bindTaskOpening(client, epicId, this.opening);
            } catch {
              this.fail("unsupported");
              return;
            }
            window.clearTimeout(this.timeout);
            this.presentation = {
              ...this.presentation,
              status: "granted",
              grant: event,
            };
            this.changed();
            break;
          case "confirmed":
            this.barrier = event.confirmation;
            this.match();
            break;
          case "ready":
            if (
              !this.acknowledged ||
              this.barrier?.confirmationId !== event.confirmationId
            )
              return;
            this.presentation = { ...this.presentation, ready: true };
            this.changed();
            break;
          case "offer":
            this.opening.receipt(event.offerId, false);
            break;
        }
      },
    });
  }

  appliedSnapshot(attemptId: string | undefined, revision: string | undefined) {
    if (
      !attemptId ||
      !revision ||
      attemptId !== this.opening.binding?.attemptId
    )
      return;
    this.applied = revision;
    this.match();
  }

  private match() {
    const frame = this.barrier;
    if (
      this.signal.aborted ||
      frame === null ||
      frame.cut.revision !== this.applied ||
      frame.cut.anchor !== "state" ||
      frame.cut.window !== 0 ||
      frame.cut.empty ||
      frame.readId !== null ||
      this.presentation.confirmation === frame ||
      !this.opening.permits()
    )
      return;
    this.presentation = { ...this.presentation, confirmation: frame };
    taskOpenStage(this.epicId, "task-confirmed");
    this.changed();
  }

  painted(frame: OpenViewConfirmation) {
    if (
      this.signal.aborted ||
      this.acknowledged ||
      this.presentation.confirmation !== frame ||
      !this.opening.permits()
    )
      return;
    this.acknowledged = true;
    this.opening.painted(frame);
  }

  handOver() {
    const transport = this.transport;
    if (!transport || !this.opening.permits())
      throw new Error("Task transport unavailable");
    this.transport = null;
    return transport;
  }

  private fail(status: "withdrawn" | "unavailable" | "unsupported") {
    if (this.signal.aborted) return;
    const phases = {
      withdrawn: "refused",
      unsupported: "unsupported",
      unavailable: "task-failure",
    } as const;
    taskOpenStage(this.epicId, phases[status]);
    this.presentation = {
      task: this,
      status,
      grant: null,
      confirmation: null,
      ready: false,
    };
    this.close(status);
    this.changed();
    if (status === "withdrawn") {
      for (const notify of withdrawals) notify(this.epicId);
    }
  }

  close(reason: string) {
    if (this.signal.aborted) return;
    this.lifetime.abort(reason);
    window.clearTimeout(this.timeout);
    this.detachClient();
    this.detachLanes?.();
    this.opening.close();
    this.transport?.close();
    this.transport = null;
  }
}

import type { OpenChatSubscribeWindowedServerFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { createStore } from "zustand/vanilla";
import { v4 as uuidv4 } from "uuid";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import type { ChatStreamClientHandle } from "./chat-session-store";

interface Address {
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
}

type StatusFrame = Extract<
  OpenChatSubscribeWindowedServerFrame,
  { kind: "waitingTriggerStatus" }
>;
export type WaitingTriggerStatus = StatusFrame["status"];
interface View {
  readonly active: boolean;
  readonly statuses: ReadonlyMap<string, WaitingTriggerStatus>;
  // An action id holds the button through acknowledgement and publication.
  // A rejected action leaves null so the card can offer another press.
  readonly dismissals: ReadonlyMap<string, string | null>;
}
const idle: View = {
  active: false,
  statuses: new Map(),
  dismissals: new Map(),
};

// One controller per live chat, above virtualized rows. A parent's requests bar
// can attend a child too. Only a surface editing this very bot may start a pass.
export class WaitingTriggers {
  readonly view = createStore<View>(() => idle);
  private readonly editors = new Map<string, string>();
  private readonly seen = new Set<string>();
  private acceptedOwner: string | null = null;
  private generation = 0;
  private scheduled = false;
  private held = false;

  constructor(
    private readonly address: Address,
    private readonly attendees: ReadonlySet<string>,
    private readonly client: () => ChatStreamClientHandle | null,
  ) {}

  setEditor(
    surfaceId: string,
    editor: (Address & { ownerUserId: string }) | null,
  ): void {
    if (
      editor &&
      editor.hostId === this.address.hostId &&
      this.matches(editor)
    ) {
      this.editors.set(surfaceId, editor.ownerUserId);
    } else {
      this.editors.delete(surfaceId);
    }
    this.refresh();
  }

  private matches(frame: { epicId: string; chatId: string }): boolean {
    return (
      frame.epicId === this.address.epicId &&
      frame.chatId === this.address.chatId
    );
  }

  // A held subscription resumes in order without a snapshot. Cancel the
  // queued pass, but keep the owner and any dismissal awaiting a reply.
  hold(): void {
    this.held = true;
    if (this.view.getState() === idle) return;
    this.generation++;
    this.scheduled = false;
    this.view.setState({ active: false, statuses: new Map() });
  }

  open(continued: boolean): void {
    if (this.held && !continued) this.reset();
    this.held = false;
    this.refresh();
  }

  reset(): void {
    this.held = false;
    this.acceptedOwner = null;
    this.clear();
  }

  private clear(): void {
    this.generation++;
    this.scheduled = false;
    this.seen.clear();
    this.view.setState(idle, true);
  }

  accept(owner: string | null, messages: readonly OpenMessage[]): void {
    if (owner !== this.acceptedOwner) this.clear();
    this.acceptedOwner = owner;
    this.refresh();
    this.observe(messages, true);
  }

  refresh(): void {
    if (this.held) return;
    const eligible = [...this.editors].filter(
      ([, owner]) => owner === this.acceptedOwner,
    );
    if (eligible.length === 0 || this.client() === null) {
      if (this.view.getState() !== idle) this.clear();
      return;
    }
    const active = eligible.some(([id]) => this.attendees.has(id));
    if (active === this.view.getState().active) return;
    if (!active) {
      // Blur stops this read pass, but an outstanding dismissal still owns
      // its button and the same subscriber can return to a private refusal.
      this.generation++;
      this.scheduled = false;
      const statuses = new Map(this.view.getState().statuses);
      for (const [id, status] of statuses) {
        if (status === "checking") statuses.delete(id);
      }
      this.view.setState({ active: false, statuses });
      return;
    }
    this.view.setState({ active: true });
    this.request();
  }

  completed(blockId: string): void {
    if (!this.view.getState().active || this.seen.has(blockId)) return;
    this.seen.add(blockId);
    this.request();
  }

  private request(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    const generation = this.generation;
    queueMicrotask(() => {
      if (this.generation !== generation) return;
      this.scheduled = false;
      const client = this.client();
      if (!client) return;
      const { epicId, chatId } = this.address;
      client.sendAction(
        guardHostDispatch(
          {
            kind: "resolveWaitingTriggers",
            epicId,
            chatId,
            hasBinaryPayload: false,
          } as const,
          () => this.generation === generation && this.client() === client,
        ),
      );
    });
  }

  status(frame: StatusFrame): void {
    const { active, statuses } = this.view.getState();
    if (!active || !this.matches(frame)) return;
    this.view.setState({
      statuses: new Map(statuses).set(frame.blockId, frame.status),
    });
  }

  dismiss(blockId: string): void {
    const client = this.client();
    const { active, dismissals } = this.view.getState();
    if (!client || !active || typeof dismissals.get(blockId) === "string")
      return;
    const clientActionId = uuidv4();
    const { epicId, chatId } = this.address;
    this.view.setState({
      dismissals: new Map(dismissals).set(blockId, clientActionId),
    });
    client.sendAction(
      guardHostDispatch(
        {
          kind: "dismissWaitingTrigger",
          epicId,
          chatId,
          blockId,
          clientActionId,
          hasBinaryPayload: false,
        } as const,
        () =>
          this.client() === client &&
          this.view.getState().dismissals.get(blockId) === clientActionId,
      ),
    );
  }

  acknowledge(
    clientActionId: string,
    accepted: boolean,
    code: string | null,
  ): void {
    // An accepted ack is not a replacement. Keep the button held until
    // the host's settled block arrives, even across a row remount.
    if (accepted) return;
    const { dismissals } = this.view.getState();
    for (const [blockId, id] of dismissals) {
      if (clientActionId !== id) continue;
      const next = new Map(dismissals);
      if (code === "WAITING_TRIGGER_STALE") next.delete(blockId);
      else next.set(blockId, null);
      this.view.setState({ dismissals: next });
      return;
    }
  }

  observe(messages: readonly OpenMessage[], snapshot: boolean): void {
    const { statuses, dismissals } = this.view.getState();
    if (this.view.getState() === idle) return;
    const nextStatuses = new Map(statuses);
    const nextDismissals = new Map(dismissals);
    for (const message of messages) {
      if (message.role !== "assistant") continue;
      for (const block of message.blocks) {
        if (block.type !== "tool_call") continue;
        const state = block.deferredTriggerProposal?.state;
        if (state === "waiting") {
          // A repair can add a waiting stamp without a completion. Merely
          // paging through older records must never trigger a protected read.
          if (snapshot) this.completed(block.blockId);
          continue;
        }
        this.seen.delete(block.blockId);
        nextStatuses.delete(block.blockId);
        if (
          state === undefined ||
          state === "dismissed" ||
          nextDismissals.get(block.blockId) === null
        )
          nextDismissals.delete(block.blockId);
      }
    }
    if (
      nextStatuses.size !== statuses.size ||
      nextDismissals.size !== dismissals.size
    )
      this.view.setState({
        statuses: nextStatuses,
        dismissals: nextDismissals,
      });
  }
}

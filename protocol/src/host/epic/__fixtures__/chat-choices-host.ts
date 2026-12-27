import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  ChatChoice,
  ChatChoiceResult,
  ChatChoicesRequest,
  ChatChoicesResponse,
} from "@traycer/protocol/host/epic/chat-choices";
import type { ChatRolePlace } from "@traycer/protocol/host/epic/chat-role-change";

const contract = hostRpcRegistry["epic.chatChoices"][1].versions[0].contract;
type Request = ChatChoicesRequest;
type ChoiceResponse = Extract<ChatChoicesResponse, { kind: "choices" }>;
type Place = ChatRolePlace;
type Connections = Extract<ChatChoice, { status: "refused" }>["connections"];

type Press = {
  readonly content: string;
  readonly results: readonly ChatChoiceResult[];
};
type TaskUndo = {
  chatId: string;
  undoId: string;
  until: number;
  order: number;
};
type Task = {
  life: string;
  number: number;
  open: boolean;
  expired: boolean;
  readonly choices: Map<string, ChatChoice>;
  readonly presses: Map<string, Press>;
  readonly places: Map<string, Place>;
  readonly making: Set<string>;
  readonly undo: TaskUndo[];
  nextUndo: number;
};

/** Small stateful host for protocol and client tests. */
export class ChatChoicesHostDouble {
  private lifeNumber = 1;
  private task: Task = this.newTask();
  private hasAccess = true;
  readonly savedChoicesMade: Array<{ chatId: string; place: Place }> = [];
  readonly ordinaryChanges: Array<{ chatId: string; place: Place }> = [];

  private newTask(): Task {
    return {
      life: `life-${this.lifeNumber}`,
      number: 0,
      open: true,
      expired: false,
      choices: new Map(),
      presses: new Map(),
      places: new Map(),
      making: new Set(),
      undo: [],
      nextUndo: 1,
    };
  }

  endMigration(): void {
    this.task.open = false;
  }

  refuseChoice(chatId: string, reason: string, connections: Connections): void {
    const task = this.task;
    const choice = task.choices.get(chatId);
    if (task.open || choice?.status !== "waiting") return;
    task.number += 1;
    task.choices.set(chatId, {
      ...choice,
      status: "refused",
      reason,
      connections,
    });
  }

  takeUpChoice(chatId: string): void {
    if (
      !this.task.open &&
      this.task.choices.get(chatId)?.status === "waiting"
    ) {
      this.task.making.add(chatId);
    }
  }

  isChoiceBeingMade(chatId: string): boolean {
    return this.task.making.has(chatId);
  }

  moveChatByHand(chatId: string, place: Place): void {
    const task = this.task;
    if (task.open) return;
    task.places.set(chatId, place);
    task.choices.delete(chatId);
    task.making.delete(chatId);
    task.undo.splice(
      0,
      task.undo.length,
      ...task.undo.filter((entry) => entry.chatId !== chatId),
    );
    task.number += 1;
  }

  dropChoices(): void {
    this.task.expired = true;
  }

  makeTaskAgain(): void {
    this.lifeNumber += 1;
    this.task = this.newTask();
  }

  takeAccessAway(): void {
    this.hasAccess = false;
  }

  giveAccessBack(): void {
    this.hasAccess = true;
  }

  receiveOrdinaryChange(chatId: string, place: Place): void {
    this.ordinaryChanges.push({ chatId, place });
    this.moveChatByHand(chatId, place);
  }

  whereChatStands(chatId: string): Place | undefined {
    return this.task.places.get(chatId);
  }

  async request(
    input: unknown,
  ): Promise<ChoiceResponse | { kind: "none"; reason: string }> {
    const request: Request = contract.requestSchema.parse(input);
    if (!this.hasAccess) return this.responseNone("no-access");
    const task = this.task;
    if (request.kind === "read" && task.expired)
      return this.responseNone("expired");
    if (request.kind !== "read" && request.life !== task.life) {
      return this.responseFor(
        task,
        request,
        request.chats.map(({ chatId }) => ({
          chatId,
          status: "refused",
          reason: "not-allowed",
          connections: [],
        })),
      );
    }
    if (request.kind === "read") return this.responseFor(task, request, []);
    const content = JSON.stringify(request);
    if (task.expired) {
      return this.responseFor(
        task,
        request,
        request.chats.map(({ chatId }) => ({ chatId, status: "expired" })),
      );
    }
    const previous = task.presses.get(request.requestId);
    if (previous !== undefined) {
      if (previous.content !== content)
        throw new Error("requestId content changed");
      return this.responseFor(task, request, previous.results);
    }

    const results: ChatChoiceResult[] = request.chats.map((chat) =>
      this.applyPress(task, request, chat),
    );
    task.presses.set(request.requestId, { content, results });
    return this.responseFor(task, request, results);
  }

  private applyPress(
    task: Task,
    request: Exclude<Request, { kind: "read" }>,
    chat: (typeof request.chats)[number],
  ): ChatChoiceResult {
    if (!task.open && request.kind === "save") {
      return { chatId: chat.chatId, status: "too-late" };
    }
    const current = task.choices.get(chat.chatId);
    if ((current?.number ?? 0) !== chat.seen) {
      return {
        chatId: chat.chatId,
        status: "refused",
        reason: "changed-since-asked",
        connections: [],
      };
    }
    if (request.kind === "takeBack") {
      if (current?.status !== "waiting" || task.making.has(chat.chatId)) {
        return { chatId: chat.chatId, status: "too-late" };
      }
      task.number += 1;
      task.choices.set(chat.chatId, {
        chatId: chat.chatId,
        number: task.number,
        status: "taken-back",
        place: null,
        threadsTold: false,
      });
      return { chatId: chat.chatId, status: "taken-back" };
    }
    task.number += 1;
    const choice: ChatChoice = {
      chatId: chat.chatId,
      number: task.number,
      status: "waiting",
      place: request.place,
      threadsTold: "threadsTold" in chat ? chat.threadsTold : false,
    };
    task.choices.set(chat.chatId, choice);
    return { chatId: chat.chatId, status: "saved" };
  }

  finishChoice(chatId: string, status: "changed" | "already-there"): void {
    const task = this.task;
    const choice = task.choices.get(chatId);
    if (task.open || choice?.status !== "waiting") return;
    task.number += 1;
    task.choices.set(chatId, { ...choice, status });
    task.places.set(chatId, choice.place);
    task.making.delete(chatId);
    if (status === "changed") {
      this.savedChoicesMade.push({ chatId, place: choice.place });
      task.undo.push({
        chatId,
        undoId: `undo-${task.nextUndo}`,
        until: 10,
        order: task.nextUndo,
      });
      task.nextUndo += 1;
    }
  }

  private responseFor(
    task: Task,
    request: Request,
    results: readonly ChatChoiceResult[],
  ): ChoiceResponse {
    const answer = contract.responseSchema.parse({
      kind: "choices",
      life: task.life,
      number: task.expired ? 0 : task.number,
      open: task.expired ? false : task.open,
      places: task.expired ? [] : ["bot", "agent", "thread"],
      results,
      choices: task.expired ? [] : [...task.choices.values()],
      undo: task.expired
        ? []
        : [...task.undo]
            .sort((left, right) => right.order - left.order)
            .map(({ order: _order, ...entry }) => entry),
    });
    if (answer.kind !== "choices") throw new Error("expected choices answer");
    return answer;
  }

  private responseNone(reason: string): { kind: "none"; reason: string } {
    const answer = contract.responseSchema.parse({ kind: "none", reason });
    if (answer.kind !== "none") throw new Error("expected none answer");
    return answer;
  }
}

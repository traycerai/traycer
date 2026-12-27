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
};
type Task = {
  life: string;
  number: number;
  open: boolean;
  expired: boolean;
  readonly choices: Map<string, ChatChoice>;
  readonly presses: Map<string, Press>;
  readonly places: Map<string, Place>;
  readonly placeMarks: Map<string, number>;
  readonly making: Set<string>;
  undo: TaskUndo[];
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
      placeMarks: new Map(),
      making: new Set(),
      undo: [],
    };
  }

  endMigration(): void {
    if (this.task.open) {
      this.task.open = false;
      this.task.number += 1;
    }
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

  moveChatByHand(chatId: string, place: Place): void {
    const task = this.task;
    if (task.open) return;
    task.places.set(chatId, place);
    task.placeMarks.set(chatId, (task.placeMarks.get(chatId) ?? 0) + 1);
    task.choices.delete(chatId);
    task.making.delete(chatId);
    task.undo = task.undo.filter((entry) => entry.chatId !== chatId);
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

  mark(chatId: string): string {
    return String(this.task.placeMarks.get(chatId) ?? 0);
  }

  receiveOrdinaryChange(
    chatId: string,
    place: Place,
    mark: string,
  ): "changed" | "changed-since-asked" {
    if (this.mark(chatId) !== mark) return "changed-since-asked";
    this.ordinaryChanges.push({ chatId, place });
    this.moveChatByHand(chatId, place);
    return "changed";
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

    const results =
      request.kind === "save"
        ? this.applySave(task, request)
        : request.chats.map((chat) => this.applyPress(task, request, chat));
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
      const takenBack = [...task.choices.values()]
        .filter((entry) => entry.status === "taken-back")
        .sort((left, right) => left.number - right.number);
      if (takenBack.length > 100)
        task.choices.delete(takenBack[0]?.chatId ?? "");
      return { chatId: chat.chatId, status: "taken-back", number: task.number };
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
    return { chatId: chat.chatId, status: "saved", number: task.number };
  }

  /** Destinations count as bots unless an existing standing choice says otherwise. */
  private applySave(
    task: Task,
    request: Extract<Request, { kind: "save" }>,
  ): ChatChoiceResult[] {
    const results: ChatChoiceResult[] = [];
    const requestChats = new Set(request.chats.map(({ chatId }) => chatId));
    const eligible = new Set<string>();
    for (const chat of request.chats) {
      const current = task.choices.get(chat.chatId);
      if (!task.open) results.push({ chatId: chat.chatId, status: "too-late" });
      else if ((current?.number ?? 0) !== chat.seen)
        results.push({
          chatId: chat.chatId,
          status: "refused",
          reason: "changed-since-asked",
          connections: [],
        });
      else {
        eligible.add(chat.chatId);
        results.push({ chatId: chat.chatId, status: "saved", number: 0 });
      }
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const chat of request.chats) {
        if (!eligible.has(chat.chatId)) continue;
        const destination =
          request.place.kind === "bot" ? undefined : request.place.botChatId;
        const parentMismatch =
          request.place.kind === "thread" &&
          request.place.parentChatId !== request.place.botChatId;
        const destinationChoice =
          destination === undefined ? undefined : task.choices.get(destination);
        const destinationIsNotBot =
          destinationChoice !== undefined &&
          destinationChoice.status !== "taken-back" &&
          !eligible.has(destination ?? "");
        const dependants = [...task.choices.values()].filter(
          (choice) =>
            choice.status !== "taken-back" &&
            choice.place.kind !== "bot" &&
            choice.place.botChatId === chat.chatId,
        );
        const underChoice =
          request.place.kind !== "bot" &&
          dependants.length > 0 &&
          !dependants.every((choice) => eligible.has(choice.chatId));
        if (
          parentMismatch ||
          (destination !== undefined && requestChats.has(destination)) ||
          destinationIsNotBot ||
          underChoice
        ) {
          eligible.delete(chat.chatId);
          const index = results.findIndex(
            (result) => result.chatId === chat.chatId,
          );
          results[index] = {
            chatId: chat.chatId,
            status: "refused",
            reason: underChoice ? "under-a-choice" : "not-a-bot",
            connections: [],
          };
          changed = true;
        }
      }
    }
    let standing = [...task.choices.values()].filter(
      (choice) => choice.status !== "taken-back",
    ).length;
    for (const chat of request.chats) {
      if (!eligible.has(chat.chatId)) continue;
      const previous = task.choices.get(chat.chatId);
      if (previous !== undefined && previous.status !== "taken-back")
        standing -= 1;
      if (standing >= 100) {
        eligible.delete(chat.chatId);
        const index = results.findIndex(
          (result) => result.chatId === chat.chatId,
        );
        results[index] = {
          chatId: chat.chatId,
          status: "refused",
          reason: "too-many",
          connections: [],
        };
      } else standing += 1;
    }
    for (const chat of request.chats) {
      if (!eligible.has(chat.chatId)) continue;
      task.number += 1;
      task.choices.set(chat.chatId, {
        chatId: chat.chatId,
        number: task.number,
        status: "waiting",
        place: request.place,
        threadsTold: chat.threadsTold,
      });
      const index = results.findIndex(
        (result) => result.chatId === chat.chatId,
      );
      results[index] = {
        chatId: chat.chatId,
        status: "saved",
        number: task.number,
      };
    }
    return results;
  }

  finishChoice(chatId: string, status: "changed" | "already-there"): void {
    const task = this.task;
    const choice = task.choices.get(chatId);
    if (task.open || choice?.status !== "waiting") return;
    task.number += 1;
    task.choices.set(chatId, { ...choice, status });
    task.places.set(chatId, choice.place);
    task.placeMarks.set(chatId, (task.placeMarks.get(chatId) ?? 0) + 1);
    task.making.delete(chatId);
    if (status === "changed") {
      this.savedChoicesMade.push({ chatId, place: choice.place });
      task.undo.push({
        chatId,
        undoId: `undo-${chatId}-${choice.number}`,
        until: Number.MAX_SAFE_INTEGER,
      });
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
      undo: task.expired ? [] : [...task.undo].reverse(),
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

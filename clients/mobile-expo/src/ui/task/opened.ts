import {
  searchOneChat,
  type MatchesRun,
  type MatchesState,
  type Remote,
  type SearchBase,
} from "../search/run";

/**
 * The chats whose every match is shown. The list holds them, so a row that
 * scrolls away comes back open and with the pages it had.
 */
export class OpenedChats {
  private readonly runs = new Map<
    string,
    { readonly run: MatchesRun; readonly close: () => void }
  >();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly remote: Remote,
    private readonly base: SearchBase,
    private readonly taskId: string,
  ) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Null while the chat shows its best match alone. */
  get(chatId: string): MatchesState | null {
    return this.runs.get(chatId)?.run.get() ?? null;
  }

  toggle(chatId: string): void {
    const held = this.runs.get(chatId);
    if (held === undefined) {
      const run = searchOneChat(this.remote, this.base, this.taskId, chatId);
      this.runs.set(chatId, { run, close: run.subscribe(this.tell) });
    } else {
      held.close();
      this.runs.delete(chatId);
    }
    this.tell();
  }

  more(chatId: string): void {
    this.runs.get(chatId)?.run.more();
  }

  closeAll(): void {
    for (const { close } of this.runs.values()) close();
    this.runs.clear();
  }

  private readonly tell = () => {
    for (const listener of this.listeners) listener();
  };
}

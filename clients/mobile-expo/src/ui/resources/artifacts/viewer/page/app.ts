import type { FromViewer, OutsideReply, ReadReply } from "../protocol";

declare global {
  interface Window {
    webkit?: {
      readonly messageHandlers?: Readonly<
        Record<string, { postMessage(message: unknown): void } | undefined>
      >;
    };
  }
}

function port(message: unknown): void {
  window.webkit?.messageHandlers?.traycer?.postMessage(message);
}

export function tell(message: FromViewer): void {
  port(JSON.stringify(message));
}

export function answerFile(reply: Record<string, unknown>): void {
  port(reply);
}

let lastId = 0;
export function nextId(): number {
  lastId += 1;
  return lastId;
}

function questions<T>() {
  const open = new Map<number, (reply: T) => void>();
  return {
    ask(signal: AbortSignal, question: (id: number) => FromViewer): Promise<T> {
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        const id = nextId();
        const abort = (): void => {
          if (open.delete(id)) tell({ type: "cancel", id });
          reject(new DOMException("The read was cancelled", "AbortError"));
        };
        signal.addEventListener("abort", abort, { once: true });
        open.set(id, (reply) => {
          signal.removeEventListener("abort", abort);
          resolve(reply);
        });
        tell(question(id));
      });
    },
    answer(id: number, reply: T): void {
      const settle = open.get(id);
      open.delete(id);
      settle?.(reply);
    },
  };
}

export const reads = questions<ReadReply>();
export const outsideReads = questions<OutsideReply>();

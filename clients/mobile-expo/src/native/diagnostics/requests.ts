import { describeError } from "./describe";
import { record, recordStep } from "./record";

/**
 * Notes every request and socket until the first computer answers, and only
 * those that fail after that.
 */
let everyRequest = true;

export function noteEveryRequest(next: boolean): void {
  everyRequest = next;
}

function targetOf(input: unknown): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input instanceof Request ? input.url : "?";
}

function cancelled(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function watchFetch(): void {
  const send = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const began = Date.now();
    const what = () =>
      `${init?.method ?? "GET"} ${targetOf(input).split("?", 1)[0]}`;
    const took = () => `after ${Date.now() - began} ms`;
    try {
      const response = await send(input, init);
      if (!response.ok) {
        record("warning", `Request: ${what()} ${response.status} ${took()}`);
      } else if (everyRequest) {
        recordStep("Request", `${what()} ${response.status} ${took()}`);
      }
      return response;
    } catch (error) {
      if (!cancelled(error)) {
        record(
          "warning",
          `Request: ${what()} failed ${took()}, ${describeError(error)}`,
        );
      }
      throw error;
    }
  };
}

function watchSocket(socket: WebSocket, address: string): void {
  const began = Date.now();
  const host = address.split("?", 1)[0];
  socket.addEventListener("open", () => {
    if (everyRequest) {
      recordStep("Socket", `${host} opened after ${Date.now() - began} ms`);
    }
  });
  socket.addEventListener("close", ({ code, reason }) => {
    if (code === 1000) return;
    record(
      "warning",
      `Socket: ${host} closed with ${code} ${reason} after ${Date.now() - began} ms`,
    );
  });
}

function watchSockets(): void {
  globalThis.WebSocket = new Proxy(globalThis.WebSocket, {
    construct(target, args, newTarget) {
      const socket: WebSocket = Reflect.construct(target, args, newTarget);
      watchSocket(socket, String(args[0]));
      return socket;
    },
  });
}

export function watchRequests(): void {
  watchFetch();
  watchSockets();
}

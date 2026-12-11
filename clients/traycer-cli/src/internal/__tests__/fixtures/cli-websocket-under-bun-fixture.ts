import type { StreamWebSocketLike } from "@traycer-clients/shared/host-transport/ws-stream-factory";
import type { WebSocketLike } from "@traycer-clients/shared/host-transport/ws-factory";
import {
  createCliLocalStreamWebSocketFactory,
  createCliStreamWebSocketFactory,
  createCliWebSocketFactory,
} from "../../cli-websocket";

interface FixtureSocketData {
  readonly path: string;
}

interface FixtureServerSocket {
  readonly data: FixtureSocketData;
  send(data: string): void;
}

interface FixtureServer {
  readonly port: number;
  upgrade(
    request: Request,
    options: { readonly data: FixtureSocketData },
  ): boolean;
  stop(force: boolean): void;
}

declare const Bun: {
  serve(options: {
    readonly hostname: string;
    readonly port: number;
    readonly fetch: (
      request: Request,
      server: FixtureServer,
    ) => Response | undefined;
    readonly websocket: {
      readonly message: (socket: FixtureServerSocket, message: string) => void;
    };
  }): FixtureServer;
};

const STEP_DEADLINE_MS = 5_000;

function withDeadline<T>(step: string, pending: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(
      () => reject(new Error(`${step} timed out`)),
      STEP_DEADLINE_MS,
    );
    void pending.then(resolve, reject).finally(() => clearTimeout(deadline));
  });
}

async function exchange(
  factory: string,
  socket: WebSocketLike | StreamWebSocketLike,
): Promise<{ factory: string; reply: string; closeCode: number }> {
  const opened = Promise.withResolvers<void>();
  const replied = Promise.withResolvers<string>();
  const closed = Promise.withResolvers<number>();
  const fail = (error: Error): void => {
    opened.reject(error);
    replied.reject(error);
    closed.reject(error);
  };
  // A failure rejects every stage, including those not yet awaited.
  for (const stage of [opened.promise, replied.promise, closed.promise])
    stage.catch(() => undefined);
  socket.onopen = () => opened.resolve();
  socket.onmessage = (event: { readonly data: string | Uint8Array }) =>
    replied.resolve(String(event.data));
  socket.onerror = (event) => fail(new Error(`${factory}: ${event.message}`));
  socket.onclose = (event) => {
    closed.resolve(event.code);
    fail(new Error(`${factory}: closed early with ${event.code}`));
  };

  await withDeadline(`${factory} open`, opened.promise);
  socket.send(`hello from ${factory}`);
  const reply = await withDeadline(`${factory} reply`, replied.promise);
  socket.close(1000, "exchange complete");
  const closeCode = await withDeadline(`${factory} close`, closed.promise);
  return { factory, reply, closeCode };
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request, self) =>
    self.upgrade(request, { data: { path: new URL(request.url).pathname } })
      ? undefined
      : new Response(null, { status: 400 }),
  websocket: {
    message: (socket, message) =>
      socket.send(`${socket.data.path} received ${message}`),
  },
});
const origin = `ws://127.0.0.1:${server.port}`;

try {
  const connections = [
    await exchange(
      "rpc",
      createCliWebSocketFactory().create(`${origin}/rpc`, "interactive"),
    ),
    await exchange(
      "local-stream",
      createCliLocalStreamWebSocketFactory().create(
        `${origin}/stream`,
        "interactive",
      ),
    ),
    await exchange(
      "stream",
      createCliStreamWebSocketFactory().create(
        `${origin}/stream`,
        "interactive",
      ),
    ),
  ];
  process.stdout.write(
    `${JSON.stringify({ underBun: process.versions.bun !== undefined, connections })}\n`,
  );
  server.stop(true);
} catch (error) {
  process.stderr.write(`${String(error)}\n`);
  process.exit(1);
}

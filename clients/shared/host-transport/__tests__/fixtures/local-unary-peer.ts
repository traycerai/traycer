import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import {
  clientFrameSchema,
  type HostFrame,
} from "@traycer/protocol/framework/index";
import { onTestFinished } from "vitest";
import { z } from "zod";

const PEER = String.raw`
  import { createInterface } from "node:readline";

  const send = (message) => console.log(JSON.stringify(message));
  const sockets = new Map();
  let latest = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      if (server.upgrade(request, { data: ++latest })) return;
      return new Response("upgrade required", { status: 426 });
    },
    websocket: {
      open(socket) {
        sockets.set(socket.data, socket);
      },
      message(socket, raw) {
        send({ kind: "frame", connection: socket.data, frame: JSON.parse(raw) });
      },
      close(socket, code) {
        sockets.delete(socket.data);
        send({ kind: "close", connection: socket.data, code });
      },
    },
  });
  send({ kind: "ready", port: server.port });
  for await (const line of createInterface({ input: process.stdin })) {
    const { connection, text } = JSON.parse(line);
    sockets.get(connection)?.send(text);
  }
  await server.stop(true);
`;

const peerEvent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ready"), port: z.number() }),
  z.object({
    kind: z.literal("frame"),
    connection: z.number(),
    frame: clientFrameSchema,
  }),
  z.object({
    kind: z.literal("close"),
    connection: z.number(),
    code: z.number(),
  }),
]);

export type LocalUnaryPeer = {
  readonly url: string;
  readonly next: () => Promise<z.infer<typeof peerEvent>>;
  readonly send: (connection: number, frame: HostFrame) => void;
  readonly sendRaw: (connection: number, text: string) => void;
};

export async function startLocalUnaryPeer(): Promise<LocalUnaryPeer> {
  const child = spawn("bun", ["-e", PEER], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  onTestFinished(async () => {
    child.stdin.end();
    await exited;
  });
  async function next(): Promise<z.infer<typeof peerEvent>> {
    const line = await lines.next();
    if (line.done === true) throw new Error("the local unary peer exited");
    return peerEvent.parse(JSON.parse(line.value));
  }
  function sendRaw(connection: number, text: string): void {
    child.stdin.write(JSON.stringify({ connection, text }) + "\n");
  }
  const ready = await next();
  if (ready.kind !== "ready")
    throw new Error("the local unary peer was not ready");
  return {
    url: `ws://127.0.0.1:${ready.port}/rpc`,
    next,
    send: (connection, frame) => sendRaw(connection, JSON.stringify(frame)),
    sendRaw,
  };
}

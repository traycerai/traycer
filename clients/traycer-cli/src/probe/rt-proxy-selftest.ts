/**
 * probe/rt-p1 only. Pre-flight of the harness core with no Electron: the
 * probe proxy (`@traycer-clients/shared/probe/rt-proxy-core`) with layer B
 * (`rt-tunnel-upstream`) on one relay session as the staging CLI's user, and
 * a Node client that speaks to the proxy as Chromium would (absolute-form
 * requests, CONNECT, a WebSocket inside a CONNECT, keep-alive). The credential
 * is minted in memory and never printed.
 *
 *   RT_PROBE_TARGET=staging bun src/probe/rt-proxy-selftest.ts <hostId> <epicId> <logFile>
 */
import net from "node:net";
import { appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import {
  startProbeProxy,
  type ProbeDestinationMode,
  type ProbeLogEvent,
} from "@traycer-clients/shared/probe/rt-proxy-core";
import { TunnelUpstream } from "@traycer-clients/shared/probe/rt-tunnel-upstream";
import { openProbeRelay } from "./rt-relay";

interface RawResponse {
  readonly status: number;
  readonly head: string;
  readonly body: string;
}

function readResponse(socket: net.Socket, timeoutMs: number): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("response timeout"));
    }, timeoutMs);
    const onData = (chunk: Buffer): void => {
      data = Buffer.concat([data, chunk]);
      const end = data.indexOf("\r\n\r\n");
      if (end < 0) return;
      const head = data.subarray(0, end).toString("latin1");
      const status = Number(head.split(" ")[1]);
      const lengthMatch = /content-length:\s*(\d+)/i.exec(head);
      const bodyBytes = data.subarray(end + 4);
      const wanted = lengthMatch === null ? 0 : Number(lengthMatch[1]);
      const chunked = /transfer-encoding:\s*chunked/i.test(head);
      if (status === 200 && head.startsWith("HTTP/1.1 200 Connection Established")) {
        cleanup();
        resolve({ status, head, body: "" });
        return;
      }
      if (chunked) {
        if (bodyBytes.indexOf("0\r\n\r\n") < 0) return;
      } else if (bodyBytes.length < wanted) return;
      cleanup();
      resolve({ status, head, body: bodyBytes.toString("utf8") });
    };
    const onClose = (): void => {
      cleanup();
      const text = data.toString("latin1");
      const status = Number(text.split(" ")[1] ?? "0");
      resolve({ status, head: text.split("\r\n\r\n")[0] ?? "", body: text.split("\r\n\r\n")[1] ?? "" });
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.removeListener("data", onData);
      socket.removeListener("close", onClose);
    };
    socket.on("data", onData);
    socket.once("close", onClose);
  });
}

function connectProxy(port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => resolve(socket));
    socket.once("error", reject);
  });
}

async function absoluteGet(
  port: number,
  url: string,
  auth: string | null,
  socket: net.Socket | null,
): Promise<RawResponse & { readonly socket: net.Socket }> {
  const s = socket ?? (await connectProxy(port));
  const host = new URL(url).host;
  s.write(
    `GET ${url} HTTP/1.1\r\nHost: ${host}\r\nProxy-Connection: keep-alive\r\n${auth === null ? "" : `Proxy-Authorization: ${auth}\r\n`}\r\n`,
  );
  const response = await readResponse(s, 20_000);
  return { ...response, socket: s };
}

async function connectTunnel(port: number, authority: string, auth: string | null): Promise<{ readonly status: number; readonly head: string; readonly socket: net.Socket }> {
  const s = await connectProxy(port);
  s.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${auth === null ? "" : `Proxy-Authorization: ${auth}\r\n`}\r\n`);
  const response = await readResponse(s, 20_000);
  return { status: response.status, head: response.head, socket: s };
}

async function wsEchoOver(socket: net.Socket, host: string, message: string): Promise<string> {
  const key = randomBytes(16).toString("base64");
  socket.write(
    `GET /echo HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );
  return await new Promise((resolve, reject) => {
    let data = Buffer.alloc(0);
    let upgraded = false;
    const timer = setTimeout(() => reject(new Error("ws timeout")), 15_000);
    socket.on("data", (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      if (!upgraded) {
        const end = data.indexOf("\r\n\r\n");
        if (end < 0) return;
        if (!data.subarray(0, 12).toString().includes("101")) {
          clearTimeout(timer);
          reject(new Error(`no upgrade: ${data.subarray(0, 40).toString()}`));
          return;
        }
        upgraded = true;
        data = data.subarray(end + 4);
        const payload = Buffer.from(message);
        const mask = randomBytes(4);
        const frame = Buffer.alloc(2 + 4 + payload.length);
        frame[0] = 0x81;
        frame[1] = 0x80 | payload.length;
        mask.copy(frame, 2);
        for (let i = 0; i < payload.length; i += 1) frame[6 + i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
        socket.write(frame);
      }
      if (data.length >= 2) {
        const length = (data[1] ?? 0) & 0x7f;
        if (data.length >= 2 + length) {
          clearTimeout(timer);
          resolve(data.subarray(2, 2 + length).toString());
        }
      }
    });
  });
}

function wsSendAndRead(socket: net.Socket, message: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0);
    const timer = setTimeout(() => reject(new Error("ws frame timeout")), 15_000);
    socket.on("data", (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      if (data.length >= 2) {
        const length = (data[1] ?? 0) & 0x7f;
        if (data.length >= 2 + length) {
          clearTimeout(timer);
          resolve(data.subarray(2, 2 + length).toString());
        }
      }
    });
    socket.once("close", () => reject(new Error("closed")));
    const payload = Buffer.from(message);
    const mask = randomBytes(4);
    const frame = Buffer.alloc(2 + 4 + payload.length);
    frame[0] = 0x81;
    frame[1] = 0x80 | payload.length;
    mask.copy(frame, 2);
    for (let i = 0; i < payload.length; i += 1) frame[6 + i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
    socket.write(frame);
  });
}

async function main(): Promise<void> {
  const [hostId, epicId, logFile] = process.argv.slice(2);
  if (hostId === undefined || epicId === undefined || logFile === undefined) {
    throw new Error("usage: rt-proxy-selftest <hostId> <epicId> <logFile>");
  }
  const log = (event: ProbeLogEvent): void => {
    appendFileSync(logFile, `${JSON.stringify({ t: Date.now(), ...event })}\n`);
  };
  const relay = await openProbeRelay(hostId);
  const upstream = new TunnelUpstream({
    createGrant: (id) => relay.createGrant(id),
    releaseGrant: (id) => relay.releaseGrant(id),
    openStream: (request) => relay.openStream(request),
    log,
  });
  const secret = randomBytes(24).toString("base64url");
  const good = `Basic ${Buffer.from(`probe:${secret}`).toString("base64")}`;
  const wrong = `Basic ${Buffer.from("probe:wrong").toString("base64")}`;
  let mode: ProbeDestinationMode = "A";
  const proxy = await startProbeProxy({
    realm: () => "traycer-rt-probe",
    lookupCredential: (header) => (header === good ? { label: "selftest", taskKey: epicId } : null),
    mode: () => mode,
    openLoopback: (request) =>
      upstream.open({
        epicId: request.credential.taskKey,
        taskLabel: "task-1",
        connId: request.connId,
        port: request.port,
        address: request.address,
      }),
    log,
  });
  const results: Record<string, unknown> = {};
  const record = (name: string, value: unknown): void => {
    results[name] = value;
    console.log(JSON.stringify({ [name]: value }));
  };
  try {
    const r1 = await absoluteGet(proxy.port, "http://localhost:5173/", good, null);
    record("1-localhost-5173", { status: r1.status, vm: r1.body.includes('id="who">VM') });
    const r1b = await absoluteGet(proxy.port, "http://localhost:5173/src/main.js", good, r1.socket);
    record("1b-keepalive-second-head", { status: r1b.status });
    r1.socket.destroy();
    for (const url of ["http://127.0.0.1:3001/", "http://[::1]:3001/", "http://app.localhost:3001/"]) {
      const r = await absoluteGet(proxy.port, url, good, null);
      record(`2-${url}`, { status: r.status, body: r.body.slice(0, 80) });
      r.socket.destroy();
    }
    const t = await connectTunnel(proxy.port, "localhost:3001", good);
    record("3-connect", { status: t.status });
    record("3-ws-echo", await wsEchoOver(t.socket, "localhost:3001", "ping"));
    t.socket.destroy();
    const before = proxy.stats().upstreamsOpened;
    const n1 = await absoluteGet(proxy.port, "http://localhost:5173/", null, null);
    const n2 = await absoluteGet(proxy.port, "http://localhost:5173/", wrong, null);
    const n3 = await connectTunnel(proxy.port, "localhost:3001", null);
    const n4 = await connectTunnel(proxy.port, "localhost:3001", wrong);
    record("10-no-and-wrong-credential", {
      statuses: [n1.status, n2.status, n3.status, n4.status],
      challenge: /proxy-authenticate: basic/i.test(n1.head),
      upstreamsOpenedDuring: proxy.stats().upstreamsOpened - before,
    });
    for (const s of [n1.socket, n2.socket, n3.socket, n4.socket]) s.destroy();
    const lit = await absoluteGet(proxy.port, "http://127.0.0.2:5173/", good, null);
    record("literal-127.0.0.2", { status: lit.status });
    lit.socket.destroy();
    const pub = await absoluteGet(proxy.port, "http://example.com/", good, null);
    record("modeA-public-http", { status: pub.status });
    pub.socket.destroy();
    const lt = await absoluteGet(proxy.port, "http://localtest.me:5173/", good, null);
    record("modeA-name-resolving-to-loopback", { status: lt.status, head: lt.head.split("\r\n").find((l) => l.startsWith("X-Probe")) ?? null });
    lt.socket.destroy();
    mode = "B";
    const pubB = await absoluteGet(proxy.port, "http://example.com/", good, null);
    const tlsB = await connectTunnel(proxy.port, "example.com:443", good);
    record("modeB-public", { http: pubB.status, connect: tlsB.status });
    pubB.socket.destroy();
    tlsB.socket.destroy();
    const vmB = await absoluteGet(proxy.port, "http://localhost:5173/", good, null);
    record("modeB-localhost", { status: vmB.status, vm: vmB.body.includes('id="who">VM') });
    // An open WebSocket, then the relay link is cut inside the harness.
    const held = await connectTunnel(proxy.port, "localhost:3001", good);
    await wsEchoOver(held.socket, "localhost:3001", "before-cut");
    const closed = new Promise<number | "still-open-after-15s">((resolve) => {
      const started = Date.now();
      held.socket.once("close", () => resolve(Date.now() - started));
      setTimeout(() => resolve("still-open-after-15s"), 15_000);
    });
    relay.cutLink("rt-probe selftest cut");
    const heldOutcome = await closed;
    record("9-held-socket-after-cut", heldOutcome);
    if (heldOutcome === "still-open-after-15s") {
      held.socket.removeAllListeners("data");
      const echo = await wsSendAndRead(held.socket, "after-cut").catch(
        (error: unknown) => `failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      record("9-held-ws-after-resume", echo);
    }
    held.socket.destroy();
    const grantsBefore = upstream.stats().grantsCreated;
    let after: RawResponse | null = null;
    for (let attempt = 0; attempt < 20 && after?.status !== 200; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const r = await absoluteGet(proxy.port, "http://localhost:5173/", good, null).catch(() => null);
      r?.socket.destroy();
      after = r;
    }
    record("9-after-cut", { status: after?.status ?? null, newGrants: upstream.stats().grantsCreated - grantsBefore });
    record("stats", { proxy: proxy.stats(), upstream: upstream.stats() });
  } finally {
    await proxy.close();
    relay.close();
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.log(JSON.stringify({ error: error instanceof Error ? `${error.constructor.name}: ${error.message}` : String(error) }));
    process.exit(1);
  },
);

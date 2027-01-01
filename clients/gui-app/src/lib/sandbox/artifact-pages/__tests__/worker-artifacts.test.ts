import { types } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ArtifactServer,
  type ArtifactReadSpan,
} from "../../artifact-serving/artifact-server";
import { setArtifactPages } from "../../artifact-serving/artifact-address";
import {
  mountArtifact,
  type ArtifactMount,
} from "../../artifact-serving/mount-registry";
import { hostWith } from "../../artifact-serving/test-support/fake-sandbox-bridge";
import { MAX_OPEN_READS, readArtifactPagesMessage } from "../messages";
import {
  ArtifactPagesUnsupportedError,
  WorkerSandboxArtifacts,
} from "../worker-artifacts";

/** Messages in arrival order, each awaited once. */
function queue<T>(): { push: (item: T) => void; next: () => Promise<T> } {
  const items: T[] = [];
  const waiters: ((item: T) => void)[] = [];
  return {
    push: (item) => {
      const waiter = waiters.shift();
      if (waiter === undefined) items.push(item);
      else waiter(item);
    },
    next: () => {
      const item = items.shift();
      return item === undefined
        ? new Promise((resolve) => waiters.push(resolve))
        : Promise.resolve(item);
    },
  };
}

/** The worker's end of one mount's channel. */
function workerEnd(port: MessagePort) {
  const inbox = queue<unknown>();
  port.onmessage = (event: MessageEvent<unknown>) => inbox.push(event.data);
  return {
    next: inbox.next,
    send: (message: object) => port.postMessage(message),
    read: (id: string, path: string) =>
      port.postMessage({ kind: "read", id, path, offset: 0, length: 16 }),
    /** The text of the answer, past its `ack`. */
    answer: async () => {
      const ack = await inbox.next();
      const message = await inbox.next();
      // Node's MessagePort delivers bytes from outside the test window's realm.
      if (
        typeof message !== "object" ||
        message === null ||
        !("bytes" in message) ||
        !types.isUint8Array(message.bytes)
      )
        throw new Error("expected byte data");
      const reply = readArtifactPagesMessage({
        ...message,
        bytes: Uint8Array.from(message.bytes),
      });
      if (reply?.kind !== "bytes") throw new Error("expected a byte reply");
      expect(ack).toEqual({ kind: "ack", id: reply.id });
      return { id: reply.id, text: new TextDecoder().decode(reply.bytes) };
    },
  };
}

interface FakeStarter {
  readonly frame: HTMLIFrameElement;
  readonly source: Window;
  readonly origin: string;
  say(data: object, origin: string, source: Window): void;
  /** `say`, as the real starter. */
  tell(data: object): void;
  nextPort(): Promise<{ mountId: string; port: MessagePort }>;
  /** How many channels it has been handed. */
  given(): number;
}

/** Stands in for the starter page inside the frame the bridge opened. */
function starterFor(artifactId: string): FakeStarter {
  // The newest one: a failed starter's frame can outlive it beside its successor.
  const frame = Array.from(document.querySelectorAll("iframe"))
    .filter((candidate) => candidate.src.includes(`artifact-${artifactId}-`))
    .at(-1);
  const source = frame?.contentWindow;
  if (!frame || !source) throw new Error(`no starter for ${artifactId}`);
  const origin = new URL(frame.src).origin;
  const ports = queue<{ mountId: string; port: MessagePort }>();
  let given = 0;
  // `vi.spyOn` types only the two-argument overload; the frame goes with the
  // test, so there is nothing to restore.
  Object.defineProperty(source, "postMessage", {
    value: (
      message: { mountId: string },
      target: string,
      transfer: MessagePort[],
    ) => {
      expect(target).toBe(origin);
      given += 1;
      ports.push({ mountId: message.mountId, port: transfer[0] });
    },
  });
  const say = (data: object, from: string, window_: Window): void => {
    const event = new MessageEvent("message", { data, origin: from });
    Object.defineProperty(event, "source", { value: window_ });
    window.dispatchEvent(event);
  };
  return {
    frame,
    source,
    origin,
    say,
    tell: (data: object) => say(data, origin, source),
    nextPort: ports.next,
    given: () => given,
  };
}

function server(files: Record<string, string>, readSpan: ArtifactReadSpan) {
  return new ArtifactServer({
    treePath: "",
    manifest: {
      files: Object.fromEntries(
        Object.entries(files).map(([path, text]) => [
          path,
          {
            sha256: text,
            byteLength: text.length,
            mediaType: "text/plain",
            status: "published",
          },
        ]),
      ),
    },
    readSpan,
    document: {
      policySource: "http:",
      csp: null,
      theme: {
        appliesToRoot: true,
        colorScheme: "light",
        background: null,
        variables: {},
      },
      nonce: "n",
      shortcuts: [],
    },
  });
}

/** A file's hash is its content here. */
const readText: ArtifactReadSpan = (sha256, offset, length) =>
  Promise.resolve({
    bytes: new TextEncoder().encode(sha256).slice(offset, offset + length),
    totalBytes: sha256.length,
    mediaType: "text/plain",
  });
const stuck: ArtifactReadSpan = () => new Promise(() => undefined);

const serving = (text: string) => server({ "a.txt": text }, readText);

let bridge: WorkerSandboxArtifacts;
const mounts: ArtifactMount[] = [];

beforeEach(() => {
  setArtifactPages("https://*.pages.test");
  bridge = new WorkerSandboxArtifacts();
});

afterEach(() => {
  for (const mount of mounts.splice(0)) mount.dispose();
  setArtifactPages(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mountOn(artifactId: string, files: ArtifactServer): ArtifactMount {
  const mount = mountArtifact(hostWith(bridge), files, artifactId);
  mounts.push(mount);
  return mount;
}

/** A first mount of an artifact, taken all the way to ready. */
async function open(artifactId: string, files: ArtifactServer) {
  const mount = mountOn(artifactId, files);
  const starter = starterFor(artifactId);
  starter.tell({ kind: "starter-ready" });
  const { port } = await starter.nextPort();
  starter.tell({ kind: "port-adopted", mountId: mount.mountId });
  await mount.ready;
  return { mount, starter, worker: workerEnd(port) };
}

/** Another board of an artifact whose starter is already up. */
async function openBeside(
  starter: FakeStarter,
  artifactId: string,
  files: ArtifactServer,
) {
  const mount = mountOn(artifactId, files);
  const { port } = await starter.nextPort();
  starter.tell({ kind: "port-adopted", mountId: mount.mountId });
  await mount.ready;
  return { mount, worker: workerEnd(port) };
}

describe("WorkerSandboxArtifacts", () => {
  it("answers a read on a mount's channel from its own files, whatever the read says", async () => {
    const one = await open("a1", serving("one"));
    await openBeside(one.starter, "a1", serving("two"));

    one.worker.send({
      kind: "read",
      id: "1",
      path: "a.txt",
      offset: 0,
      length: 16,
      mountId: "another",
    });

    expect(await one.worker.answer()).toEqual({ id: "1", text: "one" });
  });

  it("refuses a file the artifact does not hold", async () => {
    const { worker } = await open("a1", serving("one"));

    worker.read("1", "secret.txt");

    expect(await worker.next()).toEqual({ kind: "ack", id: "1" });
    expect(await worker.next()).toMatchObject({
      kind: "unavailable",
      id: "1",
      status: 404,
    });
  });

  it("keeps two mounts' equal read ids apart, and a cancel to its own mount", async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const aborted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const later: ArtifactReadSpan = async (sha256, offset, length, signal) => {
      if (sha256 === "one") first.resolve();
      else second.resolve();
      await release.promise;
      return readText(sha256, offset, length, signal);
    };
    const files = server({ "a.txt": "one" }, later);
    const serve = vi.spyOn(files, "serve");
    const one = await open("a1", files);
    const two = await openBeside(
      one.starter,
      "a1",
      server({ "a.txt": "two" }, later),
    );
    one.worker.read("1", "a.txt");
    two.worker.read("1", "a.txt");
    await Promise.all([first.promise, second.promise]);

    serve.mock.calls[0][0].signal.addEventListener(
      "abort",
      () => aborted.resolve(),
      { once: true },
    );
    one.worker.send({ kind: "cancel", id: "1" });
    await aborted.promise;
    await vi.waitFor(() => expect(one.mount.reading()).toBe(false));
    expect(two.mount.reading()).toBe(true);
    release.resolve();

    expect(await two.worker.answer()).toEqual({ id: "1", text: "two" });
  });

  it("drops a second read with an id that is still open", async () => {
    const files = server({ "a.txt": "one" }, stuck);
    const serve = vi.spyOn(files, "serve");
    const { worker } = await open("a1", files);

    worker.read("1", "a.txt");
    worker.read("1", "a.txt");
    worker.read("2", "a.txt");

    expect(await worker.next()).toEqual({ kind: "ack", id: "1" });
    expect(await worker.next()).toEqual({ kind: "ack", id: "2" });
    expect(serve).toHaveBeenCalledTimes(2);
  });

  it("answers one read too many with 503 and no `ack`", async () => {
    const { worker } = await open("a1", server({ "a.txt": "one" }, stuck));
    for (let id = 0; id <= MAX_OPEN_READS; id += 1)
      worker.read(String(id), "a.txt");

    for (let id = 0; id < MAX_OPEN_READS; id += 1)
      expect(await worker.next()).toEqual({ kind: "ack", id: String(id) });

    expect(await worker.next()).toMatchObject({
      kind: "unavailable",
      id: String(MAX_OPEN_READS),
      status: 503,
    });
  });

  it("cancels the open reads of a replaced channel, and ignores the old one", async () => {
    const files = server({ "a.txt": "one" }, stuck);
    const serve = vi.spyOn(files, "serve");
    const { mount, starter, worker } = await open("a1", files);
    worker.read("1", "a.txt");
    expect(await worker.next()).toEqual({ kind: "ack", id: "1" });

    starter.tell({ kind: "need-port", mountId: mount.mountId });
    const next = workerEnd((await starter.nextPort()).port);
    expect(serve.mock.calls[0][0].signal.aborted).toBe(true);

    worker.send({ kind: "cancel", id: "1" });
    worker.read("2", "a.txt");
    next.read("1", "a.txt");

    expect(await next.next()).toEqual({ kind: "ack", id: "1" });
    expect(serve).toHaveBeenCalledTimes(2);
    expect(serve.mock.calls[1][0].signal.aborted).toBe(false);
  });

  it("gives every open mount a new channel when the worker is back, and says so", async () => {
    const one = await open("a1", serving("one"));
    const two = await openBeside(one.starter, "a1", serving("two"));
    const interrupted: string[] = [];
    bridge.workerServing.onInterrupted(({ mountId }) =>
      interrupted.push(mountId),
    );

    one.starter.tell({ kind: "starter-ready" });
    const given = [await one.starter.nextPort(), await one.starter.nextPort()];

    expect(interrupted).toEqual([one.mount.mountId, two.mount.mountId]);
    const worker = workerEnd(given[1].port);
    worker.read("1", "a.txt");
    expect(await worker.answer()).toEqual({ id: "1", text: "two" });
  });

  it("gives a mount still waiting a second channel, without calling it interrupted", async () => {
    const interrupted: string[] = [];
    bridge.workerServing.onInterrupted(({ mountId }) =>
      interrupted.push(mountId),
    );
    const mount = mountOn("a1", serving("one"));
    const starter = starterFor("a1");
    starter.tell({ kind: "starter-ready" });
    await starter.nextPort();

    starter.tell({ kind: "starter-ready" });
    await starter.nextPort();
    starter.tell({ kind: "port-adopted", mountId: mount.mountId });

    await mount.ready;
    expect(interrupted).toEqual([]);
  });

  it("closes one of two boards and leaves the other reading, then removes the starter", async () => {
    const one = await open("a1", serving("one"));
    const two = await openBeside(one.starter, "a1", serving("two"));

    one.mount.dispose();
    two.worker.read("1", "a.txt");

    expect(await two.worker.answer()).toEqual({ id: "1", text: "two" });
    expect(one.starter.frame.isConnected).toBe(true);
    two.mount.dispose();
    await vi.waitFor(() => expect(one.starter.frame.isConnected).toBe(false));
  });

  it("ignores a message from another window or another origin", async () => {
    const mount = mountOn("a1", serving("one"));
    const starter = starterFor("a1");

    starter.say({ kind: "starter-ready" }, starter.origin, window);
    starter.say(
      { kind: "starter-ready" },
      "https://other.test",
      starter.source,
    );
    starter.tell({ kind: "starter-ready" });
    await starter.nextPort();
    starter.tell({ kind: "port-adopted", mountId: mount.mountId });
    await mount.ready;

    // Either one, had it counted, made the last a second start and a second channel.
    expect(starter.given()).toBe(1);
  });

  it("ignores a `need-port` for a mount of another artifact's starter", async () => {
    const one = await open("a1", serving("one"));
    const two = await open("b2", serving("two"));

    one.starter.tell({ kind: "need-port", mountId: two.mount.mountId });

    expect(one.starter.given()).toBe(1);
    expect(two.starter.given()).toBe(1);
  });

  it.each([
    { reason: "unsupported", unsupported: true },
    { reason: "failed", unsupported: false },
  ])(
    "rejects on `starter-failed: $reason`",
    async ({ reason, unsupported }) => {
      const mount = mountOn("a1", serving("one"));
      starterFor("a1").tell({ kind: "starter-failed", reason });

      const error: unknown = await mount.ready.catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(Error);
      expect(error instanceof ArtifactPagesUnsupportedError).toBe(unsupported);
    },
  );

  it.each(["no starter answers", "the worker never takes the channel"])(
    "rejects after 10 seconds when %s",
    async (stall) => {
      vi.useFakeTimers();
      const mount = mountOn("a1", serving("one"));
      const rejected = expect(mount.ready).rejects.toThrow("in time");
      if (stall !== "no starter answers")
        starterFor("a1").tell({ kind: "starter-ready" });

      await vi.advanceTimersByTimeAsync(10_000);

      await rejected;
    },
  );

  it("opens a new starter after one failed, though a mount still holds it", async () => {
    const first = mountOn("a1", serving("one"));
    const second = mountOn("a1", serving("two"));
    const failed = starterFor("a1");
    failed.tell({ kind: "starter-failed", reason: "failed" });
    await Promise.allSettled([first.ready, second.ready]);
    first.dispose();

    // `second` still holds the failed starter's frame.
    const third = mountOn("a1", serving("three"));
    const starter = starterFor("a1");
    expect(starter.frame).not.toBe(failed.frame);
    starter.tell({ kind: "starter-ready" });
    await starter.nextPort();
    starter.tell({ kind: "port-adopted", mountId: third.mountId });
    await third.ready;

    second.dispose();
    const fourth = await openBeside(starter, "a1", serving("four"));
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    fourth.worker.read("1", "a.txt");
    expect(await fourth.worker.answer()).toEqual({ id: "1", text: "four" });
  });

  it("gives each artifact and each tab an address of its own", () => {
    const address = (tab: WorkerSandboxArtifacts, artifactId: string) =>
      tab.artifactOrigin({ artifactId });
    const other = new WorkerSandboxArtifacts();

    expect(address(bridge, "a1")).toBe(address(bridge, "a1"));
    expect(address(bridge, "a1")).toMatch(
      /^https:\/\/artifact-a1-[0-9a-f]{16}\.pages\.test$/,
    );
    expect(address(other, "a1")).not.toBe(address(bridge, "a1"));
  });

  it("lets a page's policy admit `http:` only for a pages site served over it", () => {
    expect(bridge.policySource).toBeNull();
    setArtifactPages("http://*.localhost:5173");
    expect(new WorkerSandboxArtifacts().policySource).toBe("http:");
  });

  it("rejects an artifact whose id cannot be in an address", async () => {
    const mount = mountOn(`media-${"a".repeat(64)}`, serving("one"));

    await expect(mount.ready).rejects.toThrow("Invalid artifact address");
    expect(document.querySelector("iframe")).toBeNull();
  });
});

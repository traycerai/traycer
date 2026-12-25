import "./browser-globals";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { ComputerClient, ConnectionState } from "../../client";
import { chatServing, type ChatServing } from "../serving";

const directory = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let hosts: { hostId: string; connectable: boolean }[] = [];
  return {
    getSnapshot: () => ({ hosts }),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    show(connectable: boolean) {
      hosts = [{ hostId: "other", connectable }];
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../directory/hosts", () => ({ hostDirectory: () => directory }));

function client(initial: ConnectionState["state"]) {
  let value: ConnectionState = { state: initial, since: 0, refusal: null };
  const listeners = new Set<() => void>();
  const computer: ComputerClient = {
    name: "Computer",
    account: null,
    pool: () => null,
    copies: () => null,
    tasks: () => Promise.resolve([]),
    chats: () => Promise.resolve([]),
    open: () => {
      throw new Error("Not opened here.");
    },
    dispose: () => undefined,
    remote: {
      session: { sendUnary: () => Promise.reject(new Error("Not asked.")) },
      streamClient: new FakeStreamClient(true),
      hostId: "other",
      userId: "user",
      signal: new AbortController().signal,
      unaryVersion: () => null,
      connection: {
        get: () => value,
        retry: () => undefined,
        subscribe(listener) {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
      },
    },
  };
  return {
    computer,
    listeners,
    become(state: ConnectionState["state"]) {
      value = { state, since: Date.now(), refusal: null };
      for (const listener of listeners) listener();
    },
  };
}

function serve(
  peer: () => Promise<ComputerClient>,
  cloud: ComputerClient | null,
) {
  const release = vi.fn();
  const dial = vi.fn(async () => ({ computer: await peer(), release }));
  const source = chatServing(
    { ...client("connected").computer, borrow: dial, copies: () => cloud },
    { hostId: "other", taskId: "task", chatId: "chat" },
  );
  const places: ChatServing["place"][] = [source.get().place];
  const stop = source.subscribe(() => places.push(source.get().place));
  return { source, dial, release, places, stop };
}

const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const refused = () => Promise.reject(new Error("Away."));

beforeEach(() => {
  vi.useFakeTimers();
  directory.show(false);
});

afterEach(() => {
  vi.useRealTimers();
});

it("waits for a computer that connects soon, never showing the cloud", async () => {
  const owner = client("connecting");
  const cloud = client("connected");
  const run = serve(() => Promise.resolve(owner.computer), cloud.computer);
  await after(1_000);
  owner.become("connected");
  await after(1_000);
  expect(run.places).toEqual(["connecting", "computer"]);
  expect(run.source.get().client).toBe(owner.computer);
  expect(run.release).not.toHaveBeenCalled();
  run.stop();
  expect(run.release).toHaveBeenCalledTimes(1);
});

it("shows the cloud after the wait, then the computer once it connects", async () => {
  const owner = client("connecting");
  const cloud = client("connected");
  const run = serve(() => Promise.resolve(owner.computer), cloud.computer);
  await after(1_499);
  expect(run.source.get().place).toBe("connecting");
  await after(1);
  expect(run.source.get().client).toBe(cloud.computer);
  owner.become("connected");
  expect(run.places).toEqual(["connecting", "cloud", "computer"]);
  run.stop();
});

it("shows the cloud at once when the computer refuses, and dials again when it is listed as reachable", async () => {
  const owner = client("connected");
  const cloud = client("connected");
  let away = true;
  const run = serve(
    () => (away ? refused() : Promise.resolve(owner.computer)),
    cloud.computer,
  );
  await after(0);
  expect(run.source.get().place).toBe("cloud");
  away = false;
  directory.show(true);
  await after(0);
  expect(run.places).toEqual(["connecting", "cloud", "computer"]);
  run.stop();
});

it("stays on a reconnecting computer and leaves a lost one", async () => {
  const owner = client("connected");
  const cloud = client("connected");
  const run = serve(() => Promise.resolve(owner.computer), cloud.computer);
  await after(0);
  owner.become("reconnecting");
  await after(5_000);
  expect(run.source.get().place).toBe("computer");
  owner.become("lost");
  expect(run.places).toEqual(["connecting", "computer", "cloud"]);
  expect(run.release).toHaveBeenCalledTimes(1);
  run.stop();
});

it("is nowhere with neither, until a retry reaches the computer", async () => {
  const owner = client("connected");
  let away = true;
  const run = serve(
    () => (away ? refused() : Promise.resolve(owner.computer)),
    null,
  );
  await after(0);
  expect(run.source.get()).toEqual({
    place: "nowhere",
    client: null,
    refused: false,
  });
  away = false;
  run.source.retry();
  await after(0);
  expect(run.dial).toHaveBeenCalledTimes(2);
  expect(run.source.get().place).toBe("computer");
  run.stop();
});

it("ignores an answer that arrives after the last reader left", async () => {
  const owner = client("connected");
  let answer: (computer: ComputerClient) => void = () => undefined;
  const run = serve(
    () => new Promise((resolve) => (answer = resolve)),
    client("connected").computer,
  );
  run.stop();
  answer(owner.computer);
  await after(0);
  expect(run.source.get().place).toBe("connecting");
  expect(run.release).toHaveBeenCalledTimes(1);
  expect(owner.listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

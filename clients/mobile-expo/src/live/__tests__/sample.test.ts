import "./browser-globals";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { getNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { StreamFrameEnvelope } from "@traycer/protocol/host-transport/stream-session";
import { demo } from "../../demo";
import { call } from "../directory/rpc";
import { refuse } from "../sample/host/answers";
import { sampleAreas } from "../sample/host/areas";
import { connectionOf } from "../sample/host/connection";
import { openSampleRemote } from "../sample/host/remote";
import { openSampleStream } from "../sample/host/streams";
import { sampleEnvironments, sampleHosts } from "../sample/hosts";
import { sampleUserId } from "../sample/records";

vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
  Linking: {},
  Platform: { OS: "ios" },
}));

const host = { hostId: "under-test", userId: sampleUserId, delayMs: 10 };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** `answer`, once the simulated wait is over. */
async function settle<T>(answer: Promise<T>): Promise<T> {
  answer.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1_000);
  return answer;
}

it("answers as a computer does: a new copy each time, and its own refusals", async () => {
  const branches = [{ name: "main", isCurrent: true, isRemoteOnly: false }];
  const { remote, close } = openSampleRemote({
    ...host,
    streamClient: openSampleStream({ ...host, streams: {} }),
    answers: {
      "worktree.listBranches": () => ({ branches, uncommittedFileCount: 0 }),
      "host.status": () => refuse("FORBIDDEN", "Not yours."),
    },
  });
  const list = () =>
    settle(
      call(
        remote,
        "worktree.listBranches",
        { workspacePath: "/work", includeRemote: true },
        null,
      ),
    );
  const before = await list();
  branches.push({ name: "next", isCurrent: false, isRemoteOnly: false });
  expect(before.branches).toHaveLength(1);
  expect((await list()).branches).toHaveLength(2);
  await expect(
    settle(call(remote, "host.status", {}, null)),
  ).rejects.toMatchObject({ code: "FORBIDDEN", message: "Not yours." });
  await expect(
    settle(call(remote, "environment.status", {}, null)),
  ).rejects.toMatchObject({ code: "E_HOST_UNSUPPORTED" });
  expect(getNegotiatedHostMethods(host.hostId)).toEqual(
    new Set(["worktree.listBranches", "host.status"]),
  );
  close();
  expect(remote.connection.get().state).toBe("lost");
});

it("opens a stream, and ends one that the computer turns down", async () => {
  const seen: string[] = [];
  const client = openSampleStream({
    ...host,
    streams: {
      "chat.subscribe": (_params, push) => {
        push({ kind: "first", hasBinaryPayload: false }, null);
        return {
          receive: (frame) => push(frame, null),
          close: () => seen.push("closed"),
        };
      },
      "artifact.subscribe": () => refuse("NOT_FOUND", "It is gone."),
    },
  });
  const chat = client.subscribe("chat.subscribe", {
    epicId: "task",
    chatId: "chat",
  });
  chat.onStatusChange((status) => seen.push(status));
  chat.onServerFrame(({ kind }: StreamFrameEnvelope) => seen.push(kind));
  await vi.advanceTimersByTimeAsync(10);
  chat.sendClientFrame({ kind: "echo", hasBinaryPayload: false }, null);
  await vi.advanceTimersByTimeAsync(10);
  chat.close();
  expect(seen).toEqual(["open", "first", "echo", "closed"]);
  expect(client.getMethodSupport("epic.state.subscribe")).toBe("unsupported");
});

it("has one area for each method", () => {
  const world = {
    userId: sampleUserId,
    hosts: sampleHosts(),
    environments: sampleEnvironments,
    full: true,
  };
  const names = sampleAreas
    .map((area) => area(world))
    .flatMap(({ answers, streams }) => [
      ...Object.keys(answers),
      ...Object.keys(streams),
    ]);
  expect(names.filter((name, at) => names.indexOf(name) !== at)).toEqual([]);
});

it("connects to the sample's computers, except one that is away", async () => {
  const account = await demo.signIn(
    () => undefined,
    new AbortController().signal,
  );
  const listed = await account.computers();
  expect(
    listed.map(({ hostId, connectable }) => [hostId, connectable]),
  ).toEqual([
    ["sample", true],
    ["studio", true],
    ["travel", false],
  ]);
  await expect(account.connect("travel")).rejects.toMatchObject({
    code: "unavailable",
  });
  const mac = await account.connect("sample");
  const team = await mac.peer?.("design-mini");
  assert(team !== undefined);
  expect(connectionOf(team)?.hostId).toBe("design-mini");
  await account.signOut();
  expect(connectionOf(team)?.connection.get().state).toBe("lost");
});

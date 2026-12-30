import { EventEmitter } from "node:events";
import type { IpcMainInvokeEvent } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  LIST_CHECK_HEADER,
  listAnswerDigest,
} from "@traycer/protocol/common/list-check";
import { LIST_READ_HEADER } from "@traycer/protocol/common/list-read";
import { listVolume } from "@traycer/protocol/common/list-volume";
import {
  SANDBOX_LIST_READ_LIMIT_MS,
  type SandboxListSend,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { buildAuthBridge } from "../../../electron-preload/auth-bridge";
import { sanitizeLogValue } from "../../app/logger";
import { registerSandboxListIpc } from "../sandbox-list-ipc";

const invoke = vi.hoisted(() =>
  vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>(),
);
vi.mock("electron-log", () => ({ default: {} }));
vi.mock("electron", () => ({
  ipcRenderer: { on: vi.fn(), invoke },
}));

const base = listAnswerDigest("sandboxes", {}, { sandboxes: [] });
const request: SandboxListSend = {
  bearer: "user-token",
  read: "chat-dock:timer",
  body: JSON.stringify({ check: { base, map: "", rev: 1 } }),
  timeoutMs: 10000,
  fallback: false,
};
const transport = buildAuthBridge().sandboxListTransport;
const send = vi.fn<typeof fetch>();
const sender = () =>
  Object.assign(new EventEmitter(), { isDestroyed: () => false });
let windowSender = sender();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", send);
  windowSender = sender();
  const handlers = new Map<
    string,
    (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  >();
  registerSandboxListIpc(
    {
      handleInvoke(channel, handler) {
        handlers.set(channel, handler);
      },
    },
    "https://server.test/base",
    async () => "proxy-token",
  );
  invoke.mockImplementation(async (channel, ...args) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error("Channel missing");
    return handler({ sender: windowSender } as IpcMainInvokeEvent, ...args);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  send.mockReset();
});

it("sends exactly the check string and counts adoption once from its own window", async () => {
  const note = vi.spyOn(listVolume, "note");
  const { id, serverBaseUrl } = await transport.prepare();
  const text = JSON.stringify({
    kind: "unchanged",
    base,
    digest: base,
    rev: 1,
  });
  send.mockResolvedValueOnce(new Response(text));
  expect(await transport.send(id, request)).toEqual({
    kind: "response",
    status: 200,
    hint: null,
    text,
  });
  const [url, init] = send.mock.calls[0];
  expect(url).toBe(serverBaseUrl + "/api/sandboxes/list-check");
  expect(init).toMatchObject({
    method: "POST",
    redirect: "manual",
    body: request.body,
  });
  const headers = new Headers(init?.headers);
  expect(headers.get("authorization")).toBe("Bearer user-token");
  expect(headers.get("proxy-authorization")).toBe("Bearer proxy-token");
  expect(headers.get("content-type")).toBe("application/json");
  expect(headers.get(LIST_READ_HEADER)).toBe("chat-dock:timer");
  await expect(transport.send(id, request)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  const owner = windowSender;
  windowSender = sender();
  await transport.finish(id, "accept");
  expect(note).not.toHaveBeenCalled();
  windowSender = owner;
  await transport.finish(id, "accept");
  await transport.finish(id, "accept");
  expect(note.mock.calls).toEqual([["sandboxes", "accepted"]]);
});

it("keeps the original GET and hint, charging recovery at send and success at adoption", async () => {
  const note = vi.spyOn(listVolume, "note");
  const { id } = await transport.prepare();
  send.mockResolvedValueOnce(
    new Response('{"sandboxes":[]}', {
      headers: { [LIST_CHECK_HEADER]: "sandboxes/1" },
    }),
  );
  const reply = await transport.send(id, {
    ...request,
    body: null,
    fallback: true,
    read: "chat-dock:retry",
  });
  expect(reply).toMatchObject({ status: 200, hint: "sandboxes/1" });
  const [url, init] = send.mock.calls[0];
  expect(url).toBe("https://server.test/base/api/sandboxes");
  expect(init).toMatchObject({ method: "GET", body: null });
  expect(new Headers(init?.headers).get(LIST_READ_HEADER)).toBe(
    "chat-dock:retry",
  );
  expect(note.mock.calls).toEqual([["sandboxes", "fallbacks"]]);
  await transport.finish(id, "accept");
  expect(note.mock.calls).toEqual([
    ["sandboxes", "fallbacks"],
    ["sandboxes", "accepted"],
  ]);
});

it("drops unadopted, expired, closed-window and failed receipts", async () => {
  const note = vi.spyOn(listVolume, "note");
  for (const reason of ["discard", "expiry", "destroyed", "failed"]) {
    const { id } = await transport.prepare();
    send.mockResolvedValueOnce(
      new Response("{}", { status: reason === "failed" ? 503 : 200 }),
    );
    await transport.send(id, request);
    if (reason === "discard") await transport.finish(id, "discard");
    if (reason === "expiry") vi.advanceTimersByTime(SANDBOX_LIST_READ_LIMIT_MS);
    if (reason === "destroyed") windowSender.emit("destroyed");
    await transport.finish(id, "accept");
  }
  expect(note).not.toHaveBeenCalled();
});

it.each(
  [401, 403].flatMap((status) => [
    { status, method: "GET", body: null, fallback: false },
    { status, method: "GET", body: null, fallback: true },
    { status, method: "POST", body: request.body, fallback: false },
  ]),
)(
  "keeps the $method refusal status $status when its body is interrupted (recovery $fallback)",
  async ({ status, body, fallback }) => {
    const { id } = await transport.prepare();
    const failed = new ReadableStream({
      start(controller) {
        controller.error(new Error("cut"));
      },
    });
    send.mockResolvedValueOnce(new Response(failed, { status }));
    expect(
      await transport.send(id, { ...request, body, fallback }),
    ).toMatchObject({
      kind: "response",
      status,
      text: "",
    });
    await transport.finish(id, "discard");
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it("distinguishes failed body delivery, complete invalid JSON and a redirect without replay", async () => {
  const failed = new ReadableStream({
    start(controller) {
      controller.error(new Error("cut"));
    },
  });
  send
    .mockResolvedValueOnce(new Response(failed))
    .mockResolvedValueOnce(new Response("{"))
    .mockResolvedValueOnce(
      new Response(null, { status: 307, headers: { location: "/other" } }),
    );
  const exchange = async () => {
    const { id } = await transport.prepare();
    const response = await transport.send(id, request);
    await transport.finish(id, "discard");
    return response;
  };
  expect(await exchange()).toMatchObject({ kind: "network-error" });
  expect(await exchange()).toMatchObject({
    kind: "response",
    status: 200,
    text: "{",
  });
  expect(await exchange()).toMatchObject({ kind: "response", status: 307 });
  expect(send).toHaveBeenCalledTimes(3);
});

it("counts a verified whole from a check as one fallback and one adoption", async () => {
  const note = vi.spyOn(listVolume, "note");
  const { id } = await transport.prepare();
  send.mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        kind: "whole",
        rev: 1,
        base,
        digest: base,
        data: { sandboxes: [] },
      }),
    ),
  );
  await transport.send(id, request);
  await transport.finish(id, "accept-whole");
  await transport.finish(id, "accept-whole");
  expect(note.mock.calls).toEqual([
    ["sandboxes", "fallbacks"],
    ["sandboxes", "accepted"],
  ]);
});

it("refuses a host-filtered body on the account bridge before dispatch", async () => {
  const { id } = await transport.prepare();
  await expect(
    transport.send(id, {
      ...request,
      body: JSON.stringify({ hostId: "one-host", check: { rev: 1, base } }),
    }),
  ).rejects.toThrow();
  await transport.finish(id, "discard");
  expect(send).not.toHaveBeenCalled();
});

it("aggregates adopted patches once per validated label in the local volume minute, without changing the HTTP report", async () => {
  const log = vi.fn();
  const close = listVolume.start("desktop", "2.0.0", () => true, log);
  const counts = {
    changedRows: 3,
    activityOnlyRows: 2,
    activityOnlyBytes: 1300,
    avoidableBytes: 1298,
  };
  const receive = async (read: SandboxListSend["read"]) => {
    const { id } = await transport.prepare();
    send.mockResolvedValueOnce(new Response("{}"));
    await transport.send(id, { ...request, read });
    return id;
  };
  try {
    const first = await receive("chat-dock:timer");
    await transport.finish(first, "accept", counts);
    await transport.finish(first, "accept", counts);
    await transport.finish(await receive("chat-dock:timer"), "accept", counts);
    await transport.finish(
      await receive("account-refresh:ring"),
      "accept",
      counts,
    );
    await transport.finish(await receive("chat-dock:timer"), "discard", counts);
    await transport.finish(await receive("chat-dock:timer"), "accept", {
      ...counts,
      changedRows: -1,
    });
    const extra = { ...counts, detail: "unexpected" };
    await transport.finish(await receive("chat-dock:timer"), "accept", extra);
    const ordinary = await transport.prepare();
    send.mockResolvedValueOnce(new Response("{}"));
    await transport.send(ordinary.id, { ...request, body: null });
    await transport.finish(ordinary.id, "accept", counts);
    vi.advanceTimersByTime(60_000);
    expect(log).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sandboxPatches: [
          {
            read: "chat-dock:timer",
            changedRows: 6,
            activityOnlyRows: 4,
            activityOnlyBytes: 2600,
            avoidableBytes: 2596,
          },
          { read: "account-refresh:ring", ...counts },
        ],
      }),
    );
    const header = listVolume.header("account-refresh:ring", true);
    expect(header).toMatch(/;sandboxes\/6\/0\/\d+$/);
    vi.advanceTimersByTime(60_000);
    expect(log.mock.calls[1][0]).not.toHaveProperty("sandboxPatches");
  } finally {
    close();
  }
});

it("keeps the entire minute through desktop sanitization with 21 distinct patch labels", async () => {
  const log = vi.fn();
  const close = listVolume.start(
    "desktop",
    "2.0.0",
    () => true,
    (interval) => log(sanitizeLogValue(interval, 0)),
  );
  try {
    for (const caller of [
      "chat-dock",
      "sandbox-page",
      "sandbox-query",
    ] as const) {
      for (const reason of [
        "mount",
        "timer",
        "focus",
        "mutation",
        "retry",
        "user-action",
        "reconcile",
      ] as const) {
        const { id } = await transport.prepare();
        send.mockResolvedValueOnce(new Response("{}"));
        await transport.send(id, { ...request, read: `${caller}:${reason}` });
        await transport.finish(id, "accept", {
          changedRows: 3,
          activityOnlyRows: 2,
          activityOnlyBytes: 1300,
          avoidableBytes: 1298,
        });
      }
    }
    vi.advanceTimersByTime(60_000);
    expect(log.mock.calls[0][0]).toMatchObject({
      sandboxPatchTotals: {
        changedRows: 63,
        activityOnlyRows: 42,
        activityOnlyBytes: 27300,
        avoidableBytes: 27258,
      },
    });
    vi.advanceTimersByTime(60_000);
    expect(log.mock.calls[1][0]).not.toHaveProperty("sandboxPatchTotals");
  } finally {
    close();
  }
});

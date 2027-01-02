import { it, expect } from "vitest";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import {
  requestScopedTask,
  scopedTaskViaHttp,
  type ScopedTaskCall,
  type ScopedTaskExchange,
} from "../scoped-task";
import type { EnvironmentTransportRequest } from "../../environment/environment-cloud";

const call: ScopedTaskCall = {
  method: "scoped.epic.list",
  path: "/api/tasks/scoped/list",
  payload: {
    environmentId: directory.authorized[0].environmentId,
    cursor: "opaque",
    limit: 100,
  },
};
const server = "https://tasks.example.invalid";
function service(header: string) {
  const sent: EnvironmentTransportRequest[] = [];
  const exchange: ScopedTaskExchange = (bearerToken, input) =>
    scopedTaskViaHttp(
      server,
      { bearerToken, proxyToken: null },
      (request) => {
        sent.push(request);
        return Promise.resolve(
          request.method === "GET"
            ? { status: 200, text: null, scopedMethods: header }
            : { status: 200, text: '{"nextCursor":"next"}' },
        );
      },
      input,
    );
  return { exchange, sent };
}
it("negotiates on the task server, then sends the exact cursor and environment once", async () => {
  const { exchange, sent } = service("scoped.epic.list@1.0");
  await expect(
    requestScopedTask(() => "ticket", exchange, call, "operation"),
  ).resolves.toEqual({ nextCursor: "next" });
  expect(sent.map(({ url, method, body }) => ({ url, method, body }))).toEqual([
    { url: server + "/api/scoped-methods", method: "GET", body: null },
    { url: server + call.path, method: "POST", body: call.payload },
  ]);
});
it("refuses an unrelated directory advertisement before sending a task body", async () => {
  const { exchange, sent } = service("scoped.directory.list@1.0");
  await expect(
    requestScopedTask(() => "ticket", exchange, call, "operation"),
  ).rejects.toThrow();
  expect(sent.map((item) => item.method)).toEqual(["GET"]);
});
it("stops a stale action when the account changes during negotiation", async () => {
  const { exchange, sent } = service("scoped.epic.list@1.0");
  let active = true;
  const switchAccount: ScopedTaskExchange = async (token, input) => {
    const result = await exchange(token, input);
    active = false;
    return result;
  };
  await expect(
    requestScopedTask(
      () => (active ? "ticket" : null),
      switchAccount,
      call,
      "operation",
    ),
  ).rejects.toThrow();
  expect(sent.map((item) => item.method)).toEqual(["GET"]);
});
it("only allows registered task paths in the shell", async () => {
  const calls: EnvironmentTransportRequest[] = [];
  await expect(
    scopedTaskViaHttp(
      server,
      { bearerToken: "ticket", proxyToken: null },
      (request) => {
        calls.push(request);
        return Promise.resolve({ status: 200, text: "{}" });
      },
      { ...call, path: "/api/tasks/move/scoped/confirm" },
    ),
  ).rejects.toThrow();
  expect(calls).toEqual([]);
});

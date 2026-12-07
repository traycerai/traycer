import { expect, it } from "vitest";
import { HostRequestCoordinator } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { hostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

it("sends each environment hand-over through the fifo scheduler", async () => {
  const coordinator = new HostRequestCoordinator({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
  const domain = { bindingToken: {}, requestContext: {} };
  const authority = {
    endpoint: { hostId: "host-1", websocketUrl: "ws://host.invalid/rpc" },
    bearer: { getBearerToken: () => "token", identity: { userId: "user-1" } },
    abortSignal: new AbortController().signal,
  };
  let release: (value: { applied: boolean }) => void = () => {};
  let started: () => void = () => {};
  const firstSent = new Promise<void>((resolve) => {
    started = resolve;
  });
  let sends = 0;
  const submit = () =>
    coordinator.request({
      hostId: "host-1",
      userId: "user-1",
      method: "environment.readNow",
      params: { environmentId: "env-1" },
      authority,
      authorityDomain: domain,
      signal: undefined,
      execute: () => {
        sends += 1;
        if (sends === 1) {
          started();
          return new Promise<{ applied: boolean }>((resolve) => {
            release = resolve;
          });
        }
        return Promise.resolve({ applied: true });
      },
    });
  const first = submit();
  await firstSent;
  const second = submit();
  expect(sends).toBe(1);
  release({ applied: true });
  expect(await first).toEqual({ applied: true });
  expect(await second).toEqual({ applied: true });
  expect(sends).toBe(2);
});

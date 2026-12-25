import { expect, it } from "vitest";
import { HostRequestCoordinator } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { hostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

it("sends every save's hand-over, with one read open at a time", async () => {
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
  const sent: AbortSignal[] = [];
  const answer = Promise.withResolvers<{ applied: boolean }>();
  const saves = Array.from({ length: 20 }, () =>
    coordinator.request({
      hostId: "host-1",
      userId: "user-1",
      method: "environment.readNow",
      params: { environmentId: "env-1" },
      authority,
      authorityDomain: domain,
      signal: undefined,
      execute: (captured) => {
        sent.push(captured.abortSignal);
        return answer.promise;
      },
    }),
  );

  expect(sent).toHaveLength(20);
  expect(sent.filter((signal) => !signal.aborted)).toEqual([sent[19]]);
  answer.resolve({ applied: true });
  expect(await Promise.all(saves)).toEqual(
    Array.from({ length: 20 }, () => ({ applied: true })),
  );
});

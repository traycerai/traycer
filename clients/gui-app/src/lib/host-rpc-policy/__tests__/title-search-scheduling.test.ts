import { describe, expect, it } from "vitest";
import type { ChatTitleSearchResponse } from "@traycer/protocol/host/epic/chat-title-search";
import { HostRequestCoordinator } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { hostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "../host-method-policy-table";

function setup() {
  const coordinator = new HostRequestCoordinator({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
  const domain = { bindingToken: {}, requestContext: {} };
  const authority = {
    endpoint: { hostId: "host", websocketUrl: "ws://host.invalid/rpc" },
    bearer: {
      getBearerToken: () => "bearer",
      identity: { userId: "viewer" },
    },
    abortSignal: new AbortController().signal,
  };
  return (
    text: string,
    execute: () => Promise<ChatTitleSearchResponse>,
    signal: AbortSignal | undefined,
  ) =>
    coordinator.request({
      hostId: "host",
      userId: "viewer",
      method: "epic.searchChatTitles",
      params: {
        epicId: "task",
        hasDocReplica: false,
        text,
        group: null,
        roles: null,
        archived: "include",
        limit: 200,
        after: null,
        scan: null,
      },
      authority,
      authorityDomain: domain,
      signal,
      execute,
    });
}

const done: ChatTitleSearchResponse = {
  kind: "chunk",
  hits: [],
  nextScan: null,
};

describe("title search scheduling", () => {
  it("keeps three different texts for one task independent while the first is held", async () => {
    const submit = setup();
    const held = Promise.withResolvers<ChatTitleSearchResponse>();
    const started: string[] = [];
    const read = (text: string) => async () => {
      started.push(text);
      return text === "first" ? held.promise : done;
    };
    const first = submit("first", read("first"), undefined);
    const rest = Promise.allSettled([
      submit("second", read("second"), undefined),
      submit("third", read("third"), undefined),
    ]);
    expect(await rest).toEqual([
      { status: "fulfilled", value: done },
      { status: "fulfilled", value: done },
    ]);
    expect(started).toEqual(["first", "second", "third"]);
    held.resolve(done);
    expect(await first).toEqual(done);
  });

  it("lets the same text run again after a search box cancels a held reply", async () => {
    const submit = setup();
    const closed = new AbortController();
    const started = Promise.withResolvers<void>();
    const held = Promise.withResolvers<ChatTitleSearchResponse>();
    const first = submit(
      "plan",
      async () => {
        started.resolve();
        return held.promise;
      },
      closed.signal,
    );
    const completion = Promise.allSettled([first]);
    await started.promise;
    closed.abort();
    expect((await completion)[0].status).toBe("rejected");
    try {
      await expect(
        submit("plan", () => Promise.resolve(done), undefined),
      ).resolves.toEqual(done);
    } finally {
      held.resolve(done);
    }
  });
});

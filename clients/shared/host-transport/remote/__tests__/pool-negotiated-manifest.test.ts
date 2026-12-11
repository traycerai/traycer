import { afterEach, describe, expect, it, vi } from "vitest";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { retireAllRemoteSessions } from "../active-remote-sessions";
import {
  getNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "../../negotiated-manifest-registry";
import {
  mountPoolSessionFixture,
  type ReadyPoolSessionFixture,
} from "./ready-session-fixture";

let fixture: ReadyPoolSessionFixture | null = null;

afterEach(() => {
  fixture?.close();
  fixture = null;
  retireAllRemoteSessions();
  resetNegotiatedManifests();
});

describe("the methods a pool session records from its handshake", () => {
  it("leave out the methods dispatch never sends to the pool and keep the ones it does", async () => {
    const mounted = mountPoolSessionFixture({
      entry: poolEntry,
      userId: "user-1",
      bearer: new MutableBearerLease("user-token", "user-1"),
      chatSubscribeVersion: null,
      authPolicy: "durable",
      autoAcknowledge: false,
    });
    fixture = mounted;
    // Non-floor unary methods in the optional channel: one addressed-peer
    // and one target-host.
    mounted.peer.setOptionalRpcMethods(["epic.setPinned", "autoJudge.get"]);
    mounted.start();
    await vi.waitFor(() => {
      expect(mounted.peer.opens).toHaveLength(1);
    });
    mounted.acknowledgeOpen();
    await vi.waitFor(() => {
      expect(mounted.transport.session.isReady()).toBe(true);
    });

    const recorded = getNegotiatedHostMethods(POOL_HOST_ID);
    if (recorded === null)
      throw new Error("the pool handshake recorded nothing");
    // target-host, sender-host: the ack lists them, the pool never serves them.
    expect(recorded.has("terminal.create")).toBe(false);
    expect(recorded.has("epic.renameChat")).toBe(false);
    expect(recorded.has("agent.sendMessage")).toBe(false);
    // account-wide and addressed-peer methods stay recorded.
    expect(recorded.has("epic.listTasks")).toBe(true);
    expect(recorded.has("host.status")).toBe(true);
    // The optional channel is merged in and filtered the same way.
    expect(recorded.has("autoJudge.get")).toBe(false);
    expect(recorded.has("epic.setPinned")).toBe(true);
  });
});

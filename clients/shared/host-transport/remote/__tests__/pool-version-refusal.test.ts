import { afterEach, describe, expect, it, vi } from "vitest";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { SESSION_CONTROL_STREAM_ID } from "@traycer/protocol/host-transport/mux";
import { retireAllRemoteSessions } from "../active-remote-sessions";
import { poolSessionPresence } from "../pool-session-presence";
import {
  mountPoolSessionFixture,
  type ReadyPoolSessionFixture,
} from "./ready-session-fixture";

const USER = "user-1";

let fixture: ReadyPoolSessionFixture | null = null;

afterEach(() => {
  fixture?.close();
  fixture = null;
  retireAllRemoteSessions();
  // The singleton outlives the test; an admission forgets what it recorded.
  poolSessionPresence.versionDoor(POOL_HOST_ID, USER).admitted();
});

describe("a pool transport's refusal of this app's version", () => {
  it("is recorded on the pool presence when the pool answers the open with INCOMPATIBLE naming this app", async () => {
    const mounted = mountPoolSessionFixture({
      entry: poolEntry,
      userId: USER,
      bearer: new MutableBearerLease("user-token", USER),
      chatSubscribeVersion: null,
      authPolicy: "durable",
      autoAcknowledge: false,
    });
    fixture = mounted;
    mounted.start();
    await vi.waitFor(() => {
      expect(mounted.peer.opens).toHaveLength(1);
    });
    expect(poolSessionPresence.refusesAppVersion(POOL_HOST_ID)).toBe(false);

    mounted.sendStreamFatal(SESSION_CONTROL_STREAM_ID, {
      code: "INCOMPATIBLE",
      reason: "This app is too old for the pool",
      incompatibleMethods: null,
      upgradeGuidance: { clientShouldUpgrade: true, hostShouldUpgrade: false },
    });

    await vi.waitFor(() => {
      expect(poolSessionPresence.refusesAppVersion(POOL_HOST_ID)).toBe(true);
    });
  });
});

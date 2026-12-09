import { afterEach, describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  mountReadyRemoteSession,
  type ReadyPoolSessionFixture,
} from "@traycer-clients/shared/host-transport/remote/__tests__/ready-session-fixture";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";

let fixture: ReadyPoolSessionFixture | null = null;

afterEach(() => {
  cleanup();
  fixture?.close();
  fixture = null;
  retireAllRemoteSessions();
  resetNegotiatedManifests();
});

describe("useHostSupportsMethod on the pool after its handshake", () => {
  it("is false for a computer's method the ack lists and true for one the pool serves", async () => {
    fixture = await mountReadyRemoteSession({
      entry: poolEntry,
      userId: "user-1",
      bearer: new MutableBearerLease("user-token", "user-1"),
      chatSubscribeVersion: null,
    });

    const renamesChat = renderHook(() =>
      useHostSupportsMethod(POOL_HOST_ID, "epic.renameChat"),
    );
    const listsTasks = renderHook(() =>
      useHostSupportsMethod(POOL_HOST_ID, "epic.listTasks"),
    );

    expect(listsTasks.result.current).toBe(true);
    expect(renamesChat.result.current).toBe(false);
  });
});

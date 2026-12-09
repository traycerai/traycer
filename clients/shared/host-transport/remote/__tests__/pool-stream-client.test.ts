import { afterEach, describe, expect, it, vi } from "vitest";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import { retireAllRemoteSessions } from "../active-remote-sessions";
import {
  mountReadyRemoteSession,
  type ReadyPoolSessionFixture,
} from "./ready-session-fixture";

let fixture: ReadyPoolSessionFixture | null = null;

afterEach(() => {
  fixture?.close();
  fixture = null;
  retireAllRemoteSessions();
});

async function mountPool(): Promise<ReadyPoolSessionFixture> {
  fixture = await mountReadyRemoteSession({
    entry: poolEntry,
    userId: "user-1",
    bearer: new MutableBearerLease("user-token", "user-1"),
    chatSubscribeVersion: null,
  });
  return fixture;
}

describe("a pool transport's stream client", () => {
  it("refuses a computer-only stream with E_COMPUTER_NEEDED and sends no frame for it", async () => {
    const pool = await mountPool();
    const closed = Promise.withResolvers<FatalErrorDetails>();
    const stream = pool.transport.streamClient.subscribe(
      "pr.subscribeListForEpic",
      { epicId: "epic-1", mode: "foreground" },
    );
    stream.onStatusChange((status, reason) => {
      if (status === "closed" && reason?.kind === "fatalError")
        closed.resolve(reason.details);
    });

    await expect(closed.promise).resolves.toMatchObject({
      code: "E_COMPUTER_NEEDED",
    });
    expect(pool.peer.subscribeFrames).toEqual([]);
  });

  it("still opens a stream the cloud answers", async () => {
    const pool = await mountPool();
    const stream = pool.transport.streamClient.subscribe("artifact.subscribe", {
      epicId: "epic-1",
      artifactId: "artifact-1",
      authorityEpoch: "epoch-1",
    });
    try {
      await vi.waitFor(() => {
        expect(pool.peer.subscribeFrames).toHaveLength(1);
      });
    } finally {
      stream.close();
    }
  });
});

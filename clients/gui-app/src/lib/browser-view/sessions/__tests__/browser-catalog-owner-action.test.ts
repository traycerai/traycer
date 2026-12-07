import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { BrowserSessionsServerFrame } from "@traycer/protocol/host/browser/contracts";
import type { DurableStreamTransport } from "@/lib/host/durable-stream-transport";
import {
  closeBrowserCatalogTab,
  runBrowserCatalogOwnerAction,
} from "@/lib/browser-view/sessions/browser-catalog-owner-action";
import { acquireBrowserSessionsCoordinator } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import { openBrowserTabFromSessions } from "@/lib/browser-view/tiles/pending-browser-tab";
import {
  coordinatorKey,
  epicScope,
  owner,
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import { appLogger } from "@/lib/logger";
import { useAuthStore } from "@/stores/auth/auth-store";

const SNAPSHOT: BrowserSessionsServerFrame = {
  kind: "snapshot",
  hasBinaryPayload: false,
  sessions: [sessionInfo({ tabs: [tabInfo({})] })],
};

describe("closing a Browsers panel row on a device whose stream already ended", () => {
  const releasers: Array<() => void> = [];
  afterEach(() => {
    for (const release of releasers.splice(0)) release();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    vi.restoreAllMocks();
  });

  /**
   * A device coordinator held the way the link opener's provider holds it for
   * the whole life of a view tab, so a close reuses it, with its stream ended,
   * and a close of one of its tabs under way.
   */
  function closeOnEndedStream(): {
    readonly clients: readonly FakeStreamClient[];
    readonly settled: Promise<string>;
  } {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: "user-1", userName: "user-1", email: "u@example.com" },
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    const clients: FakeStreamClient[] = [];
    const runtime = {
      browserView: null,
      userId: "user-1",
      localHostId: null,
      presentation: null,
      navigateNested: () => null,
      openTransport: (): DurableStreamTransport => {
        const client = new FakeStreamClient(true);
        clients.push(client);
        return { wsStreamClient: client, close: () => undefined };
      },
    };
    const scope = epicScope("epic-1");
    releasers.push(
      acquireBrowserSessionsCoordinator({
        key: coordinatorKey(scope, {}),
        consumerId: Symbol("link-open-provider"),
        scope,
        owner: owner({}),
        runtime,
        createIfMissing: true,
      }),
    );
    const ended = clients.at(0)?.sessions.at(0);
    if (ended === undefined) throw new Error("no stream was subscribed");
    ended.emit(SNAPSHOT, null);
    ended.emitStatus("closed");

    const settled = closeBrowserCatalogTab({
      identity: { epicId: "epic-1", hostId: "host-1", sessionId: "session-1" },
      tabId: "tab-1",
      owner: owner({}),
      runtime,
    }).then(
      () => "closed",
      (error: unknown) => (error instanceof Error ? error.message : "rejected"),
    );
    return { clients, settled };
  }

  it("starts the device's stream again and closes the tab, instead of failing at once", async () => {
    const { clients, settled } = closeOnEndedStream();

    const restarted = clients.at(1)?.sessions.at(0);
    if (restarted === undefined) {
      throw new Error(`no stream was started again: ${await settled}`);
    }
    restarted.emit(SNAPSHOT, null);
    const request = await vi.waitFor(() => {
      const frame = restarted.sentFrames.find(
        (sent) => sent.kind === "closeTab",
      );
      if (frame === undefined) throw new Error("no closeTab was sent");
      return frame;
    });
    restarted.emit(
      {
        kind: "actionAck",
        hasBinaryPayload: false,
        requestId: String(request.requestId),
        ok: true,
        reason: null,
      },
      null,
    );

    await expect(settled).resolves.toBe("closed");
  });

  it("logs that the device's stream ended again, with the state it ended in, when the close fails", async () => {
    const warn = vi.spyOn(appLogger, "warn");
    const { clients, settled } = closeOnEndedStream();

    const restarted = clients.at(1)?.sessions.at(0);
    if (restarted === undefined) {
      throw new Error(`no stream was started again: ${await settled}`);
    }
    restarted.emitFatal("Bearer expired.");

    await expect(settled).resolves.toBe("Bearer expired.");
    expect(warn).toHaveBeenCalledWith(
      "[browser] device stream was not ready for an action",
      {
        outcome: "ended",
        lifecycle: "failed",
        inventoryReady: false,
        remoteDesktopPlacementPending: false,
        errorMessage: "Bearer expired.",
      },
    );
  });
});

describe("runBrowserCatalogOwnerAction waits on remoteDesktopPlacementPending", () => {
  afterEach(() => {
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    vi.restoreAllMocks();
  });

  function setupBridgeRun() {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: "user-1", userName: "user-1", email: "u@example.com" },
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    const bridge = new FakeBrowserViewBridge(undefined);
    const runtime = {
      browserView: bridge,
      userId: "user-1",
      localHostId: null,
      presentation: null,
      navigateNested: () => null,
      openTransport: (): DurableStreamTransport => {
        throw new Error("desktop bridge uses IPC, not direct transport");
      },
    };
    const scope = epicScope("epic-1");
    const streamKey = {
      scope,
      hostId: "remote-1",
      identityKey: "identity-remote-1",
    };
    const actionPromise = runBrowserCatalogOwnerAction({
      epicId: "epic-1",
      owner: owner({ hostId: "remote-1", identityKey: "identity-remote-1" }),
      runtime,
      action: (state) =>
        openBrowserTabFromSessions(state, null, "http://localhost:5173/"),
    });
    return { bridge, streamKey, actionPromise };
  }

  it("holds until remoteDesktopPlacementPending clears on acceptance and then dispatches openTabOnWindow", async () => {
    const { bridge, streamKey, actionPromise } = setupBridgeRun();
    let settled = false;
    void actionPromise.finally(() => {
      settled = true;
    });

    bridge.emitSessionsStreamEvent({
      key: streamKey,
      event: {
        kind: "status",
        lifecycle: "live",
        errorMessage: null,
        continuity: null,
        remoteDesktopPlacementPending: true,
        supportsReopenTabHere: false,
      },
    });
    bridge.emitSessionsStreamEvent({
      key: streamKey,
      event: {
        kind: "frame",
        frame: {
          kind: "snapshot",
          hasBinaryPayload: false,
          sessions: [],
        },
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(bridge.sendSessionsFrameCalls).toHaveLength(0);

    bridge.emitSessionsStreamEvent({
      key: streamKey,
      event: {
        kind: "frame",
        frame: {
          kind: "remoteDesktopLifecycleAcceptance",
          hasBinaryPayload: false,
          desktopWindowId: "win-1",
          accepted: true,
          refusalReason: null,
        },
      },
    });
    const sent = await vi.waitFor(() => {
      const entry = bridge.sendSessionsFrameCalls.at(0);
      if (entry === undefined) throw new Error("expected frame");
      return entry;
    });
    expect(sent.frame.kind).toBe("openTabOnWindow");
    if (sent.frame.kind !== "openTabOnWindow") {
      throw new Error("expected openTabOnWindow frame");
    }
    expect(sent.frame.sessionId).toBeNull();
    expect(sent.frame.tabId).toBeNull();
    expect(sent.frame.desktopWindowId).toBe("win-1");

    bridge.emitSessionsStreamEvent({
      key: streamKey,
      event: {
        kind: "frame",
        frame: {
          kind: "openTabOnWindowResult",
          hasBinaryPayload: false,
          requestId: sent.frame.requestId,
          result: {
            ok: true,
            placement: "placed",
            sessionId: "sess-1",
            tabId: "tab-1",
            handoffToken: null,
          },
        },
      },
    });
    await expect(actionPromise).resolves.toMatchObject({
      sessionId: "sess-1",
      tabId: "tab-1",
    });
  });

  it("falls back to openTab when remoteDesktopPlacementPending clears via <2.4 status or refusal", async () => {
    const { bridge, streamKey, actionPromise } = setupBridgeRun();

    bridge.emitSessionsStreamEvent({
      key: streamKey,
      event: {
        kind: "status",
        lifecycle: "live",
        errorMessage: null,
        continuity: null,
        remoteDesktopPlacementPending: true,
        supportsReopenTabHere: false,
      },
    });
    bridge.emitSessionsStreamEvent({
      key: streamKey,
      event: {
        kind: "frame",
        frame: {
          kind: "snapshot",
          hasBinaryPayload: false,
          sessions: [],
        },
      },
    });
    await Promise.resolve();
    expect(bridge.sendSessionsFrameCalls).toHaveLength(0);

    bridge.emitSessionsStreamEvent({
      key: streamKey,
      event: {
        kind: "status",
        lifecycle: "live",
        errorMessage: null,
        continuity: "continued",
        remoteDesktopPlacementPending: false,
        supportsReopenTabHere: false,
      },
    });
    const sent = await vi.waitFor(() => {
      const entry = bridge.sendSessionsFrameCalls.at(0);
      if (entry === undefined) throw new Error("expected frame");
      return entry;
    });
    expect(sent.frame.kind).toBe("openTab");
    if (sent.frame.kind !== "openTab") {
      throw new Error("expected openTab frame");
    }
    bridge.emitSessionsStreamEvent({
      key: streamKey,
      event: {
        kind: "frame",
        frame: {
          kind: "openTabResult",
          hasBinaryPayload: false,
          requestId: sent.frame.requestId,
          result: {
            ok: true,
            sessionId: "sess-stream",
            tabId: "tab-stream",
            handoffToken: null,
          },
        },
      },
    });
    await expect(actionPromise).resolves.toEqual({
      sessionId: "sess-stream",
      tabId: "tab-stream",
      handoffToken: null,
    });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { StreamFrameEnvelope } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { ResourcesStreamCallbacks } from "@traycer-clients/shared/host-transport/resources-stream-client";
import {
  recordStreamClientIdentity,
  recordStreamClientViewer,
} from "@/lib/host/stream-runtime-context";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { useGuestResourceReadings } from "@/stores/resources/guest-resource-readings";
import { resourcesRegistry } from "@/stores/resources/resources-registry";
import { createResourcesStore } from "@/stores/resources/resources-store";
import {
  areResourcesSuspended,
  RESOURCES_SUSPEND_GRACE_MS,
  subscribeResourcesSuspension,
} from "@/stores/resources/resources-window-suspension";
import { acquireSharedGlobalResourceStream } from "@/stores/resources/shared-global-resource-stream";

function makeClient(): FakeStreamClient {
  const client = new FakeStreamClient(false);
  recordStreamClientViewer(client, "viewer-1");
  recordStreamClientIdentity(client, "identity-a");
  return client;
}

function open(session: FakeStreamSession): void {
  session.negotiatedSchemaVersion = { major: 1, minor: 7 };
  session.emitStatus("open");
}

function snapshot(sampledAt: number): StreamFrameEnvelope {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: "__global__",
    sampledAt,
    app: null,
    owners: [],
    epic: null,
    hostTree: null,
    other: null,
    restricted: null,
  };
}

function guestSnapshot(sampledAt: number): StreamFrameEnvelope {
  return {
    ...snapshot(sampledAt),
    guest: {
      sampledAt,
      cpuPercent: 25,
      memoryUsedBytes: 1024,
      memoryTotalBytes: 2048,
    },
  };
}

function holderCallbacks(
  onSnapshot: ResourcesStreamCallbacks["onSnapshot"],
): ResourcesStreamCallbacks {
  return {
    onSnapshot,
    onUpdate: () => undefined,
    onConnectionStatus: () => undefined,
    onScopeSupport: () => undefined,
  };
}

type SharedHolder = {
  readonly setDemand: (demand: "background" | "interactive") => void;
  readonly close: () => void;
};

function suspend(): void {
  setDesktopWindowOnScreen(false);
  vi.advanceTimersByTime(RESOURCES_SUSPEND_GRACE_MS);
}

const disposers: Array<() => void> = [];
// The publisher bookkeeping is module state keyed by host, so each test uses
// a host of its own.
let hostId = "host-0";
let hostCount = 0;

beforeEach(() => {
  hostCount += 1;
  hostId = `host-${hostCount}`;
  vi.useFakeTimers();
});

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  resourcesRegistry.disposeAll();
  setDesktopWindowOnScreen(true);
  vi.useRealTimers();
});

describe("acquireSharedGlobalResourceStream across the window's suspension", () => {
  function holdInteractive(client: FakeStreamClient): SharedHolder {
    const holder = acquireSharedGlobalResourceStream(
      client,
      hostId,
      holderCallbacks(() => undefined),
    );
    disposers.push(holder.close);
    holder.setDemand("interactive");
    return holder;
  }

  function guestCpu(): number | null | undefined {
    return useGuestResourceReadings.getState().byHost.get(hostId)?.guest
      .cpuPercent;
  }

  it("closes the one session once both holders close, then opens one for both and replays its snapshot", async () => {
    const client = makeClient();
    const global = resourcesRegistry.acquireGlobal("token", hostId, () =>
      createResourcesStore({
        scope: { kind: "global" },
        streamClientFactory: (_scope, callbacks) =>
          acquireSharedGlobalResourceStream(client, hostId, callbacks),
      }),
    );
    // A second holder as the sandbox panel is one: it closes on the edge and
    // takes a new hold once React has rendered the resume.
    const holdAsPanel = (
      onSnapshot: ResourcesStreamCallbacks["onSnapshot"],
    ) => {
      const holder = acquireSharedGlobalResourceStream(
        client,
        hostId,
        holderCallbacks(onSnapshot),
      );
      holder.setDemand("interactive");
      return holder;
    };
    const panel = holdAsPanel(() => undefined);
    disposers.push(
      subscribeResourcesSuspension(() => {
        if (areResourcesSuspended()) panel.close();
      }),
    );
    expect(client.sessions).toHaveLength(1);
    open(client.sessions[0]);
    client.sessions[0].emit(snapshot(1_000), null);

    suspend();
    expect(client.sessions[0].closed).toBe(true);
    expect(client.sessions).toHaveLength(1);

    setDesktopWindowOnScreen(true);
    expect(client.sessions).toHaveLength(2);
    open(client.sessions[1]);
    client.sessions[1].emit(snapshot(2_000), null);
    expect(global.store.getState().sampledAt).toBe(2_000);

    const replayed = new Promise<number | null>((resolve) => {
      const holder = holdAsPanel((payload) => resolve(payload.sampledAt));
      disposers.push(holder.close);
    });
    await expect(replayed).resolves.toBe(2_000);
    expect(client.sessions).toHaveLength(2);
    expect(client.sessions[1].framesOfKind("setDemand")).toEqual([
      expect.objectContaining({ demand: "interactive" }),
    ]);
  });

  it.each([
    {
      release: "a demand drop",
      act: (holder: SharedHolder, _session: FakeStreamSession): void =>
        holder.setDemand("background"),
      kept: false,
    },
    {
      release: "an ordinary last close",
      act: (holder: SharedHolder, _session: FakeStreamSession): void =>
        holder.close(),
      kept: false,
    },
    {
      release: "a reconnect",
      act: (_holder: SharedHolder, session: FakeStreamSession): void =>
        session.emitStatus("reconnecting"),
      kept: false,
    },
    {
      release: "a close while the streams are suspended",
      act: (holder: SharedHolder, _session: FakeStreamSession): void => {
        suspend();
        holder.close();
      },
      kept: true,
    },
  ])(
    "after $release, still shows a published guest reading: $kept",
    ({ act, kept }) => {
      const client = makeClient();
      const holder = holdInteractive(client);
      open(client.sessions[0]);
      client.sessions[0].emit(guestSnapshot(Date.now()), null);
      expect(guestCpu()).toBe(25);

      act(holder, client.sessions[0]);

      expect(guestCpu()).toBe(kept ? 25 : undefined);
    },
  );

  it("starts a replacement transport's publisher with no reading", () => {
    const first = makeClient();
    holdInteractive(first);
    open(first.sessions[0]);
    first.sessions[0].emit(guestSnapshot(Date.now()), null);
    expect(guestCpu()).toBe(25);

    const replacement = makeClient();
    holdInteractive(replacement);
    open(replacement.sessions[0]);

    expect(guestCpu()).toBeUndefined();
  });

  it("clears a carried reading when the resumed stream sends a stale one", () => {
    const client = makeClient();
    const before = holdInteractive(client);
    open(client.sessions[0]);
    client.sessions[0].emit(guestSnapshot(Date.now()), null);
    suspend();
    before.close();
    setDesktopWindowOnScreen(true);
    holdInteractive(client);
    open(client.sessions[1]);
    expect(guestCpu()).toBe(25);

    client.sessions[1].emit(guestSnapshot(Date.now() - 61_000), null);

    expect(guestCpu()).toBeUndefined();
  });
});

describe("shared global resource stream", () => {
  it("passes a holder's request for current names on until that holder lets go", () => {
    const client = new FakeStreamClient(false);
    const [first, second] = [0, 1].map(() =>
      acquireSharedGlobalResourceStream(
        client,
        "host-a",
        holderCallbacks(() => undefined),
      ),
    );
    try {
      const [session] = client.sessions;
      session.negotiatedSchemaVersion = { major: 1, minor: 8 };
      session.emitStatus("open");

      first.refreshNames();
      expect(session.framesOfKind("refreshNames")).toHaveLength(1);
      first.close();
      first.refreshNames();
      expect(session.framesOfKind("refreshNames")).toHaveLength(1);
    } finally {
      first.close();
      second.close();
    }
  });

  it("keeps the first open after an auth redial and rebuilds once after a real drop", () => {
    const client = new FakeStreamClient(false);
    const first = acquireSharedGlobalResourceStream(
      client,
      "host-a",
      holderCallbacks(() => undefined),
    );
    const second = acquireSharedGlobalResourceStream(
      client,
      "host-a",
      holderCallbacks(() => undefined),
    );
    try {
      first.setDemand("interactive");
      const initial = client.sessions[0];
      initial.negotiatedSchemaVersion = { major: 1, minor: 5 };
      initial.emitStatus("reconnecting");
      initial.emitStatus("open");
      expect(client.sessions).toHaveLength(1);
      expect(initial.closed).toBe(false);
      expect(initial.framesOfKind("setDemand")).toEqual([
        { kind: "setDemand", demand: "interactive", hasBinaryPayload: false },
      ]);

      initial.emitStatus("reconnecting");
      initial.emitStatus("open");
      expect(client.sessions).toHaveLength(2);
      expect(initial.closed).toBe(true);
      const replacement = client.sessions[1];
      replacement.negotiatedSchemaVersion = { major: 1, minor: 5 };
      replacement.emitStatus("open");
      expect(replacement.framesOfKind("setDemand")).toEqual([
        { kind: "setDemand", demand: "interactive", hasBinaryPayload: false },
      ]);
      first.close();
      expect(replacement.framesOfKind("setDemand")).toEqual([
        { kind: "setDemand", demand: "interactive", hasBinaryPayload: false },
        { kind: "setDemand", demand: "background", hasBinaryPayload: false },
      ]);
      expect(replacement.closed).toBe(false);
      second.close();
      expect(replacement.closed).toBe(true);
    } finally {
      first.close();
      second.close();
    }
  });
});

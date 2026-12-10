import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup } from "@testing-library/react";
import type { ReactNode } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  HostStreamClientBinding,
  useHostStreamClientBindingFor as UseBindingFor,
} from "@/hooks/host/use-host-stream-client-for";

const world = vi.hoisted(
  (): {
    effectiveHostId: string | null;
    rows: Map<string, HostDirectoryEntry>;
    dialed: Array<string | null>;
    perHost: Map<string, HostStreamClientBinding>;
  } => ({
    effectiveHostId: null,
    rows: new Map(),
    dialed: [],
    perHost: new Map(),
  }),
);

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => world.effectiveHostId,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostDirectoryEntryForHostId: (hostId: string | null) =>
    hostId === null ? null : (world.rows.get(hostId) ?? null),
}));
vi.mock("@/hooks/host/use-request-context-user-id", () => ({
  useRequestContextUserId: () => "user-1",
}));
vi.mock("@/lib/host", () => ({ useHostClient: () => null }));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));
// The per-host dial, below the hook under test: every target it is asked to
// build a client for is recorded, and only a named host is answered.
vi.mock("@/hooks/host/use-host-stream-client-for", async (importOriginal) => {
  const useBindingFor: typeof UseBindingFor = (target) => {
    world.dialed.push(target?.hostId ?? null);
    return target === null ? null : (world.perHost.get(target.hostId) ?? null);
  };
  return {
    ...(await importOriginal<
      typeof import("@/hooks/host/use-host-stream-client-for")
    >()),
    useHostStreamClientBindingFor: useBindingFor,
  };
});

import { mountPrestartComposerIn } from "@/lib/epics/__tests__/new-chat-prestart-composer";
import {
  FakePrestartClient,
  prestartBinding,
  prestartHostEntry,
  prestartLaunch,
} from "@/lib/epics/__tests__/new-chat-prestart-fixtures";
import { closeAllNewChatPrestarts } from "@/lib/epics/new-chat-prestart";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";

const FOLLOWED = "host-followed";
const OTHER = "host-other";

const pins = { held: 0 };
let contextClient = new FakePrestartClient("context-client");
let otherClient = new FakePrestartClient("other-client");
let contextBinding = prestartBinding(FOLLOWED, contextClient, pins);

function Surround(props: { readonly children: ReactNode }) {
  return (
    <StreamRuntimeContext.Provider value={contextBinding}>
      {props.children}
    </StreamRuntimeContext.Provider>
  );
}

function draftFor(hostId: string) {
  return {
    draftKey: "draft-1",
    hostId,
    eligible: true,
    launch: prestartLaunch({}),
  };
}

beforeEach(() => {
  pins.held = 0;
  contextClient = new FakePrestartClient("context-client");
  otherClient = new FakePrestartClient("other-client");
  contextBinding = prestartBinding(FOLLOWED, contextClient, pins);
  world.effectiveHostId = FOLLOWED;
  world.dialed.length = 0;
  for (const hostId of [FOLLOWED, OTHER]) {
    world.rows.set(hostId, prestartHostEntry(hostId));
  }
  const entry = prestartHostEntry(OTHER);
  world.perHost.set(OTHER, {
    client: otherClient,
    transportKey: remoteAwareOwnerIdentityKey(entry, "user-1") ?? "",
    pin: () => {
      pins.held += 1;
    },
    unpin: () => {
      pins.held -= 1;
    },
  });
});

afterEach(() => {
  cleanup();
  closeAllNewChatPrestarts();
  world.rows.clear();
  world.perHost.clear();
});

describe("the transport an early start opens its stream on", () => {
  it("is the one the app already holds for the host the window follows, with no client of its own dialed", () => {
    const composer = mountPrestartComposerIn(draftFor(FOLLOWED), Surround);

    composer.edit();

    expect(contextClient.live).toHaveLength(1);
    expect(otherClient.sessions).toHaveLength(0);
    expect(pins.held).toBe(1);
    expect(world.dialed.length).toBeGreaterThan(0);
    expect(world.dialed.every((hostId) => hostId === null)).toBe(true);

    act(() => {
      composer.unmount();
    });
    expect(contextClient.live).toHaveLength(0);
    expect(pins.held).toBe(0);
  });

  it("is the host's own shared transport when the composer targets another host than the one the context names", () => {
    const composer = mountPrestartComposerIn(draftFor(OTHER), Surround);

    composer.edit();

    expect(otherClient.live).toHaveLength(1);
    expect(contextClient.sessions).toHaveLength(0);
    expect(world.dialed).toContain(OTHER);
    expect(pins.held).toBe(1);
  });
});

describe("an app transport that has closed", () => {
  it("opens nothing on it, and one stream on the rebuilt transport once that is provided", () => {
    const composer = mountPrestartComposerIn(draftFor(FOLLOWED), Surround);
    act(() => {
      contextClient.close();
    });

    composer.edit();
    expect(contextClient.sessions).toHaveLength(0);
    expect(pins.held).toBe(0);

    const rebuilt = new FakePrestartClient("rebuilt-client");
    contextBinding = prestartBinding(FOLLOWED, rebuilt, pins);
    composer.update(draftFor(FOLLOWED));

    expect(rebuilt.live).toHaveLength(1);
    expect(rebuilt.sessions).toHaveLength(1);
    expect(contextClient.sessions).toHaveLength(0);
    expect(pins.held).toBe(1);
  });

  it("is dropped when it closes under an open stream, and the rebuilt one reopens it", () => {
    const composer = mountPrestartComposerIn(draftFor(FOLLOWED), Surround);
    composer.edit();
    const first = contextClient.live[0];
    expect(first).toBeDefined();

    act(() => {
      first.status("closed", { kind: "caller" }, null);
      contextClient.close();
    });
    expect(pins.held).toBe(0);
    expect(contextClient.sessions).toHaveLength(1);

    const rebuilt = new FakePrestartClient("rebuilt-client");
    contextBinding = prestartBinding(FOLLOWED, rebuilt, pins);
    composer.update(draftFor(FOLLOWED));

    expect(rebuilt.live).toHaveLength(1);
    expect(rebuilt.sessions).toHaveLength(1);
  });
});

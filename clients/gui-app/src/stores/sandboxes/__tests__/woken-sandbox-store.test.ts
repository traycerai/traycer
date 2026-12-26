import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  recordSandboxWakes,
  useWokenSandboxStore,
} from "@/stores/sandboxes/woken-sandbox-store";

const sessions = vi.hoisted(() => ({
  ready: new Set<string>(),
  listeners: new Set<() => void>(),
}));
vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/index")
    >()),
    hasReadyRemoteSession: (hostId: string) => sessions.ready.has(hostId),
    subscribeRemoteSessionReadiness: (listener: () => void) => {
      sessions.listeners.add(listener);
      return () => sessions.listeners.delete(listener);
    },
  }),
);

const HOST_ID = "host-sbx-1";
const FIRST_AWAKE_AT = 1_800_000_000_000;

function listed(state: SandboxSummary["state"]): void {
  recordSandboxWakes([sandboxSummaryFixture({ hostId: HOST_ID, state })]);
}

function noted() {
  return useWokenSandboxStore.getState().byHostId[HOST_ID];
}

function sessionComes(): void {
  sessions.ready.add(HOST_ID);
  for (const listener of [...sessions.listeners]) listener();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(FIRST_AWAKE_AT);
  sessions.ready.clear();
  useWokenSandboxStore.setState({ byHostId: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the sandboxes seen waking", () => {
  it("notes nothing for a sandbox the list only ever named awake", () => {
    listed("awake");

    expect(noted()).toBeUndefined();
  });

  it.each([
    "suspended",
    "stopped",
    "resuming",
    "starting",
    "suspending",
    "stopping",
  ] as const)("notes the wake of a sandbox listed %s before", (state) => {
    listed(state);
    listed("awake");

    expect(noted()).toEqual({ awakeAt: FIRST_AWAKE_AT, reached: false });
  });

  it("keeps the first awake answer's time", () => {
    listed("suspended");
    listed("awake");
    vi.setSystemTime(FIRST_AWAKE_AT + 60_000);
    listed("awake");

    expect(noted()).toEqual({ awakeAt: FIRST_AWAKE_AT, reached: false });
  });

  it("starts over when the sandbox goes to sleep again", () => {
    listed("suspended");
    listed("awake");
    listed("suspending");

    expect(noted()).toEqual({ awakeAt: null, reached: false });
  });

  it("counts a session that is there at the wake", () => {
    listed("suspended");
    sessions.ready.add(HOST_ID);
    listed("awake");

    expect(noted()).toEqual({ awakeAt: FIRST_AWAKE_AT, reached: true });
  });

  it("notes a session that comes after the wake", () => {
    listed("suspended");
    listed("awake");

    sessionComes();

    expect(noted()).toEqual({ awakeAt: FIRST_AWAKE_AT, reached: true });
  });

  it.each(["destroyed", "failed"] as const)(
    "forgets a sandbox listed %s",
    (state) => {
      listed("suspended");
      listed(state);

      expect(noted()).toBeUndefined();
    },
  );

  it("forgets every sandbox when the account changes", () => {
    useAuthStore.setState({
      contextMetadata: { userId: "me", username: "Me" },
    });
    listed("suspended");

    useAuthStore.setState({
      contextMetadata: { userId: "another", username: "Another" },
    });

    expect(noted()).toBeUndefined();
  });

  it("does not take a frozen sandbox for awake", () => {
    listed("suspended");
    recordSandboxWakes([
      sandboxSummaryFixture({ hostId: HOST_ID, state: "awake", frozen: true }),
    ]);

    expect(noted()).toEqual({ awakeAt: null, reached: false });
  });
});

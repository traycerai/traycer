import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { ReactNode } from "react";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import type { ThisComputer } from "@/components/settings/move/this-computer";
import { useThisComputersMove } from "@/components/settings/move/use-this-computers-move";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";

// Read planes and the live move. Stopping sharing keeps the migration
// marker's consent, while an active upload can lack consent even though
// Overview already shows progress and needs no new invitation.

const registry = vi.hoisted((): { hosts: HostListItem[] } => ({ hosts: [] }));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({ data: { hosts: registry.hosts } }),
}));

const HOST_ID = "old";
const ACCEPTED_AT = Date.UTC(2026, 9, 20, 12);

afterEach(() => {
  registry.hosts = [];
  cleanup();
  resetNegotiatedManifests();
});

function renderMove(computer: ThisComputer): {
  readonly current: () => string;
} {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { result } = renderHook(() => useThisComputersMove(computer, true), {
    wrapper: (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    ),
  });
  return { current: () => result.current };
}

function computerAnswering(status: EnvironmentStatusResponseV14): ThisComputer {
  const { client } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: { "environment.status": () => status },
  });
  recordNegotiatedHostManifest(HOST_ID, {
    "environment.status": { major: 1, minor: 1 },
  });
  return { hostId: HOST_ID, hostName: "Old laptop", client };
}

async function settlesTo(
  status: EnvironmentStatusResponseV14,
  answer: string,
): Promise<void> {
  const move = renderMove(computerAnswering(status));
  await waitFor(() => expect(move.current()).toBe(answer));
}

describe("useThisComputersMove", () => {
  it("still has something to move after the person stopped sharing", async () => {
    await settlesTo(
      environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "stopped", broker: "stopped", room: "stopped" },
        consent: { acceptedAt: ACCEPTED_AT, planHash: "plan-1" },
        setup: { stage: "moving_settings", state: "awaiting_consent" },
      }),
      "not_moved",
    );
  });

  it("has something to move on a computer that never moved", async () => {
    await settlesTo(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
        consent: null,
        setup: { stage: "moving_settings", state: "awaiting_consent" },
      }),
      "not_moved",
    );
  });

  it("offers the move again while consent is awaited even when all planes moved", async () => {
    await settlesTo(
      environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "moved", broker: "moved", room: "moved" },
        consent: null,
        setup: { stage: "moving_settings", state: "awaiting_consent" },
      }),
      "not_moved",
    );
  });

  it("identifies a team-owned computer even when its planes are local", async () => {
    await settlesTo(
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Designers" },
        planes: { records: "local", broker: "local", room: "local" },
      }),
      "team",
    );
  });

  it("identifies a team's computer from the account's host list before its status names the team", async () => {
    registry.hosts = [
      {
        hostId: HOST_ID,
        displayName: "Old laptop",
        platform: "darwin-arm64",
        kind: "machine",
        publicKey: "made-up-public-key",
        createdAt: "2026-10-20T12:00:00.000Z",
        status: {
          connectivity: "connectable",
          viewerReachability: "unknown",
          clientCloud: "ok",
          updateState: "current",
          appVersion: "1.4.2",
          lastSeenAt: null,
        },
        owner: { kind: "team", id: "team-a", name: "Designers" },
        updatePolicy: "manual",
      },
    ];
    await settlesTo(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
      }),
      "team",
    );
  });

  it("stays quiet while a move is running, which reports no consent at all", async () => {
    await settlesTo(
      environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "moved", broker: "local", room: "local" },
        consent: null,
        setup: { stage: "moving_settings", state: "running" },
      }),
      "moving",
    );
  });

  it("reads an owed Personal to Local finish as moving, whatever its planes say", async () => {
    await settlesTo(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
        consent: null,
        setup: { stage: "moving_settings", state: "stalled" },
      }),
      "moving",
    );
  });

  it("stays quiet while a move that stopped waits for Retry", async () => {
    await settlesTo(
      environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "moved", broker: "local", room: "local" },
        consent: null,
        setup: { stage: "moving_settings", state: "failed" },
      }),
      "moving",
    );
  });

  it("has nothing to invite once every plane is in Personal", async () => {
    await settlesTo(
      environmentStatusFixture({
        principal: { kind: "personal" },
        consent: { acceptedAt: ACCEPTED_AT, planHash: "plan-1" },
        setup: { stage: "done", state: "done" },
      }),
      "moved",
    );
  });

  it("claims nothing from a computer with no host of its own", () => {
    const move = renderMove({
      hostId: null,
      hostName: "this computer",
      client: null,
    });

    expect(move.current()).toBe("unknown");
  });
});

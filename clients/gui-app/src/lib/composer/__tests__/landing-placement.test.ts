import { act, renderHook } from "@testing-library/react";
import { useComposerHostNotice } from "@/hooks/composer/use-composer-host-notice";
import { listedComputerEntry } from "@/lib/host/test-support/listed-computer-entries";
import { leaseUnavailability } from "@/lib/host/lease-unavailability";
import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { describe, expect, it } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostRpcRegistry } from "@/lib/host";
import {
  composerHostLabel,
  refuseCreateWithoutCloudVerdict,
  resolveLandingPlacement,
  type LandingPlacementTarget,
} from "@/lib/composer/landing-placement";

const TEST_WEBSOCKET_URL = "ws://127.0.0.1:4917/rpc";

/**
 * Submit-time re-validation for the landing composer:
 * "submit re-validates the resolved host is usable
 * (refuse with an inline error, never create on a silently different host)".
 *
 * App selection can differ from the chip. Create on the chip's host or
 * refuse the submission.
 */

function clientAddressing(
  hostId: string,
  websocketUrl: string | null,
): HostClient<HostRpcRegistry> {
  const activeHost: HostDirectoryEntry = {
    hostId,
    label: hostId,
    kind: "local",
    websocketUrl,
    version: "0.0.0-test",
    transportDialability: websocketUrl === null ? "not-dialable" : "dialable",
  };
  const client: Pick<
    HostClient<HostRpcRegistry>,
    "getActiveHost" | "getActiveHostId"
  > = {
    getActiveHost: () => activeHost,
    getActiveHostId: () => hostId,
  };
  return client as HostClient<HostRpcRegistry>;
}

function remoteClientAddressing(
  overrides: Partial<RemoteHostDirectoryEntry>,
): HostClient<HostRpcRegistry> {
  const activeHost: RemoteHostDirectoryEntry = {
    ...keylessDirectoryPq,
    hostId: "host-a",
    label: "Remote Mac",
    kind: "remote",
    websocketUrl: "wss://relay.test/attach",
    version: "0.0.0-test",
    transportDialability: "not-dialable",
    publicKey: "public-key",
    owner: null,
    relayFuseGrace: false,
    sandbox: null,
    remoteStatus: {
      connectivity: "offline",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: null,
      lastSeenAt: null,
    },
    ...overrides,
  };
  const client: Pick<
    HostClient<HostRpcRegistry>,
    "getActiveHost" | "getActiveHostId"
  > = {
    getActiveHost: () => activeHost,
    getActiveHostId: () => activeHost.hostId,
  };
  return client as HostClient<HostRpcRegistry>;
}

function targetWith(
  overrides: Partial<LandingPlacementTarget>,
): LandingPlacementTarget {
  return {
    resolvedHostId: "host-a",
    client: clientAddressing("host-a", TEST_WEBSOCKET_URL),
    hostLabel: "Studio Mac",
    isPinned: false,
    namedHostDead: false,
    ...overrides,
  };
}

describe("resolveLandingPlacement", () => {
  it("is ready when the resolved host is exactly what the client addresses", () => {
    const client = clientAddressing("host-a", TEST_WEBSOCKET_URL);
    const placement = resolveLandingPlacement(targetWith({ client }));
    expect(placement).toEqual({
      kind: "ready",
      hostId: "host-a",
      client,
    });
  });

  it("is ready for a pin whose own requester addresses the pinned host", () => {
    const client = clientAddressing("host-b", TEST_WEBSOCKET_URL);
    const placement = resolveLandingPlacement(
      targetWith({ resolvedHostId: "host-b", client, isPinned: true }),
    );
    expect(placement.kind).toBe("ready");
  });

  it("refuses when nothing is resolvable (∅)", () => {
    const placement = resolveLandingPlacement(
      targetWith({ resolvedHostId: null, client: null }),
    );
    expect(placement.kind).toBe("refused");
    expect(placement.kind === "refused" ? placement.message : "").toContain(
      "No device is available",
    );
  });

  // `namedHostDead` is set for a caller-NAMED host (the row-scoped modal's
  // `overrideHostId`) and for the landing composer's pick. Naming a device IS
  // the request, so a dead one is refused rather than silently substituted.
  it("refuses a named or picked host that is dead, and names it", () => {
    const placement = resolveLandingPlacement(
      targetWith({
        isPinned: true,
        namedHostDead: true,
        hostLabel: "Build Box",
      }),
    );
    expect(placement.kind).toBe("refused");
    expect(placement.kind === "refused" ? placement.message : "").toContain(
      "Build Box is offline",
    );
  });

  it("refreshes a named refusal without reviving it after dismissal or a host change", () => {
    const initial = targetWith({ namedHostDead: true, unreached: false });
    const verdict = resolveLandingPlacement(initial);
    if (verdict.kind !== "refused") throw new Error("Expected a refusal");
    const view = renderHook(
      (target: LandingPlacementTarget) =>
        useComposerHostNotice(target.resolvedHostId, null, target),
      { initialProps: initial },
    );
    const raise = () =>
      act(() =>
        view.result.current.raise({
          kind: "refused",
          message: verdict.message,
          action: null,
          namedHostDead: true,
        }),
      );
    raise();
    view.rerender({ ...initial, unreached: true });
    expect(view.result.current.notice?.message).toContain(
      `Can't reach "Studio Mac".`,
    );
    view.rerender(initial);
    expect(view.result.current.notice?.message).toBe(verdict.message);
    view.rerender({ ...initial, namedHostDead: false });
    expect(view.result.current.notice?.message).toBe(
      "Message not sent. Try again.",
    );
    act(() => view.result.current.dismiss());
    view.rerender({ ...initial, unreached: true });
    expect(view.result.current.notice).toBeNull();
    raise();
    view.rerender({ ...initial, resolvedHostId: "other" });
    view.rerender(initial);
    expect(view.result.current.notice).toBeNull();
    view.unmount();
  });
  it("refuses both listings and keeps the named draft unsent", () => {
    const lease = {
      hostId: "host-a",
      status: "dead",
      dead: { reason: "offline" },
    } as const;
    for (const status of ["offline", "connectable"] as const) {
      const entry = listedComputerEntry("host-a", "Studio Mac", status);
      const placement = resolveLandingPlacement(
        targetWith({
          isPinned: true,
          namedHostDead: true,
          unreached: leaseUnavailability(lease, entry) === "unreached",
        }),
      );
      expect(placement.kind).toBe("refused");
      expect(placement.kind === "refused" ? placement.message : "").toContain(
        status === "offline"
          ? "Studio Mac is offline"
          : `Message not sent. Can't reach "Studio Mac". It may be asleep`,
      );
    }
  });
  it("refuses when the resolved host has no client to send on", () => {
    const placement = resolveLandingPlacement(targetWith({ client: null }));
    expect(placement.kind).toBe("refused");
    expect(placement.kind === "refused" ? placement.message : "").toContain(
      "Studio Mac",
    );
  });

  it("refuses with starting copy while the resolved host has no RPC endpoint", () => {
    const placement = resolveLandingPlacement(
      targetWith({ client: clientAddressing("host-a", null) }),
    );
    expect(placement).toEqual({
      kind: "refused",
      message: "Studio Mac is starting. Wait for it to come up and send again.",
    });
  });

  it("refuses a relay-addressed remote host with a confirmed offline verdict", () => {
    const placement = resolveLandingPlacement(
      targetWith({ client: remoteClientAddressing({}) }),
    );
    expect(placement).toEqual({
      kind: "refused",
      message: "Studio Mac is offline. Wait for it to come up and send again.",
    });
  });

  // The defect this whole row exists to prevent: the chip says one machine,
  // the client would send to another. Refusing is the ONLY correct answer -
  // proceeding would place the epic (for life) on a host the user never saw.
  it("refuses rather than creating on a host the chip never showed", () => {
    const placement = resolveLandingPlacement(
      targetWith({
        resolvedHostId: "host-b",
        client: clientAddressing("host-a", TEST_WEBSOCKET_URL),
        isPinned: true,
        hostLabel: "Build Box",
      }),
    );
    expect(placement.kind).toBe("refused");
  });

  // A following composer takes the same arm: the authority can name the new
  // effective host before the directory row that makes it dialable arrives,
  // and the app-wide client is still on the old one in that window.
  it("refuses a following composer mid-switch, before the client rebinds", () => {
    const placement = resolveLandingPlacement(
      targetWith({
        resolvedHostId: "host-next",
        client: clientAddressing("host-previous", TEST_WEBSOCKET_URL),
        isPinned: false,
      }),
    );
    expect(placement.kind).toBe("refused");
  });

  it("is ready for a pinned target whose host is live", () => {
    const client = clientAddressing("host-a", TEST_WEBSOCKET_URL);
    const placement = resolveLandingPlacement(
      targetWith({ isPinned: true, namedHostDead: false, client }),
    );
    expect(placement.kind).toBe("ready");
  });
});

describe("composerHostLabel", () => {
  const entries: ReadonlyArray<HostDirectoryEntry> = [
    {
      hostId: "host-a",
      label: "Studio Mac",
      kind: "local",
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "0.0.0-test",
      transportDialability: "dialable",
    },
  ];

  it("names a listed host", () => {
    expect(composerHostLabel(entries, "host-a")).toBe("Studio Mac");
  });

  it("never leaks a raw host id for an unlisted host", () => {
    expect(composerHostLabel(entries, "host-unknown")).toBe(
      "The selected device",
    );
    expect(composerHostLabel(null, "host-a")).toBe("The selected device");
  });

  it("has copy for the ∅ case", () => {
    expect(composerHostLabel(entries, null)).toBe("This device");
  });
});

describe("refuseCreateWithoutCloudVerdict", () => {
  it("never refuses a signed-in session, whatever the host's line", () => {
    expect(
      refuseCreateWithoutCloudVerdict({
        status: "signed-in",
        negotiatedCreate: null,
        hostLabel: "Laptop",
      }),
    ).toBeNull();
    expect(
      refuseCreateWithoutCloudVerdict({
        status: "signed-in",
        negotiatedCreate: { major: 1, minor: 0 },
        hostLabel: "Laptop",
      }),
    ).toBeNull();
  });

  it("admits an unverified session on a host that serves the local-first line", () => {
    expect(
      refuseCreateWithoutCloudVerdict({
        status: "unverified",
        negotiatedCreate: { major: 1, minor: 1 },
        hostLabel: "Laptop",
      }),
    ).toBeNull();
  });

  it("refuses an unverified session on a pre-1.1 host, naming the device", () => {
    // `epic.create@1.0` would send this create to the cloud on the retained
    // credential. `@1.1` is the minor that tells the two hosts apart; it used
    // to be read off `epic.listTasks@1.6`, a proxy for the same release.
    const refusal = refuseCreateWithoutCloudVerdict({
      status: "unverified",
      negotiatedCreate: { major: 1, minor: 0 },
      hostLabel: "Laptop",
    });
    expect(refusal?.kind).toBe("refused");
    expect(refusal?.kind === "refused" ? refusal.message : "").toContain(
      "Laptop",
    );
  });

  it("refuses an unverified session before the host's manifest has arrived", () => {
    // Fails closed on `null`: a decision that could spend the withheld
    // capability does not assert the host's line without evidence.
    expect(
      refuseCreateWithoutCloudVerdict({
        status: "unverified",
        negotiatedCreate: null,
        hostLabel: "Laptop",
      })?.kind,
    ).toBe("refused");
  });
});

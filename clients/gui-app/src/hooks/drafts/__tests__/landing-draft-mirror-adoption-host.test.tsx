import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LandingDraftMirrorMount } from "@/hooks/drafts/use-landing-draft-mirror";
import { landingPlacementHostId } from "@/lib/drafts/draft-local-edits";
import { browserTabId } from "@/lib/browser-tab-identity";
import {
  landingRowIsForeign,
  type LandingDraftAdoption,
} from "@/stores/home/landing-draft-store";
import {
  composerSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

// The network side of the mount; the placement it binds is what these cases read.
vi.mock("@/hooks/drafts/use-draft-mirror-for-host", () => ({
  useDraftMirrorForHost: () => undefined,
}));
vi.mock("@/hooks/drafts/use-cloud-drafts-ingest", () => ({
  useCloudDraftsIngest: () => undefined,
}));
vi.mock("@/hooks/drafts/use-draft-mirror-flush", () => ({
  useDraftMirrorFlush: () => undefined,
}));
vi.mock("@/lib/drafts/stash-migration", () => ({
  startLocalStashMigration: () => undefined,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : {},
}));

// Traycer cloud serves while the saved pick is still connecting.
function cloudServesWhilePickConnects(): void {
  const authority = mountTestSelectionAuthority({
    hosts: [
      { hostId: "pick-host", kind: "remote", teamOwned: false, route: "relay" },
      {
        hostId: "pinned-host",
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ],
    savedPick: "pick-host",
    pool: "ready",
  });
  expect(authority.snapshot()).toMatchObject({
    effectiveHostId: "pick-host",
    servingPeer: { kind: "pool" },
  });
}

// Another ready computer serves while the saved pick is still connecting: the
// connect window a pick goes through when a computer can serve.
function computerServesWhilePickConnects(): void {
  const authority = mountTestSelectionAuthority({
    hosts: [
      { hostId: "pick-host", kind: "remote", teamOwned: false, route: "relay" },
      {
        hostId: "serving-host",
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ],
    savedPick: "pick-host",
    readyComputers: ["serving-host"],
    pool: "ready",
  });
  expect(authority.snapshot()).toMatchObject({
    effectiveHostId: "pick-host",
    servingPeer: { kind: "computer", hostId: "serving-host" },
  });
}

function adoptedOn(hostId: string): LandingDraftAdoption {
  return { state: "adopted", hostId };
}

describe("landing draft adoption host", () => {
  afterEach(() => {
    cleanup();
    useSurfaceHostSelectionStore.setState({ selections: {} });
  });

  it("stays on the pick while Traycer cloud serves and the pick connects", () => {
    cloudServesWhilePickConnects();
    render(<LandingDraftMirrorMount />);

    expect(landingPlacementHostId()).toBe("pick-host");
    expect(
      landingRowIsForeign({ origin: "own", adoption: adoptedOn("pick-host") }),
    ).toBe(false);
  });

  it("stays on the pick while another computer serves and the pick connects", () => {
    computerServesWhilePickConnects();
    render(<LandingDraftMirrorMount />);

    expect(landingPlacementHostId()).toBe("pick-host");
    expect(
      landingRowIsForeign({ origin: "own", adoption: adoptedOn("pick-host") }),
    ).toBe(false);
  });

  it("follows an honoured composer pin over the pick", () => {
    cloudServesWhilePickConnects();
    useSurfaceHostSelectionStore.setState({
      selections: { [composerSurfaceKey(browserTabId())]: "pinned-host" },
    });
    render(<LandingDraftMirrorMount />);

    expect(landingPlacementHostId()).toBe("pinned-host");
  });
});

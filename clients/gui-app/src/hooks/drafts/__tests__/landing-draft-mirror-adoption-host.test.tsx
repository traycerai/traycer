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
import {
  accountFactsOverride,
  resetAccountFacts,
} from "@/hooks/host/__tests__/new-task-host-seams";
import {
  accountFacts,
  sandboxOption,
} from "@/lib/composer/__tests__/new-task-host-fixture";
import { readComposerHostIdSnapshot } from "@/lib/composer/composer-host-snapshot";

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
vi.mock("@/lib/composer/new-bot-account-facts", async (importOriginal) =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newAccountFactsModule(await importOriginal()),
);
vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newBotHostModule(),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : {},
}));

function cloudServesWhileLocalConnects(): void {
  const authority = mountTestSelectionAuthority({
    hosts: [
      { hostId: "local-host", kind: "local", teamOwned: false, route: "relay" },
      {
        hostId: "pinned-host",
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ],
    localHostId: "local-host",
    pool: "ready",
  });
  expect(authority.snapshot()).toMatchObject({
    effectiveHostId: "local-host",
    servingPeer: { kind: "pool" },
  });
}

function computerServesWhileLocalConnects(): void {
  const authority = mountTestSelectionAuthority({
    hosts: [
      { hostId: "local-host", kind: "local", teamOwned: false, route: "relay" },
      {
        hostId: "serving-host",
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ],
    localHostId: "local-host",
    readyComputers: ["serving-host"],
    pool: "ready",
  });
  expect(authority.snapshot()).toMatchObject({
    effectiveHostId: "local-host",
    servingPeer: { kind: "computer", hostId: "serving-host" },
  });
}

function adoptedOn(hostId: string): LandingDraftAdoption {
  return { state: "adopted", hostId };
}

describe("landing draft adoption host", () => {
  afterEach(() => {
    cleanup();
    resetAccountFacts();
    useSurfaceHostSelectionStore.setState({ selections: {} });
  });

  it("stays local while Traycer cloud serves and the local computer connects", () => {
    cloudServesWhileLocalConnects();
    render(<LandingDraftMirrorMount />);

    expect(landingPlacementHostId()).toBe("local-host");
    expect(
      landingRowIsForeign({ origin: "own", adoption: adoptedOn("local-host") }),
    ).toBe(false);
  });

  it("stays local while another computer serves and the local computer connects", () => {
    computerServesWhileLocalConnects();
    render(<LandingDraftMirrorMount />);

    expect(landingPlacementHostId()).toBe("local-host");
    expect(
      landingRowIsForeign({ origin: "own", adoption: adoptedOn("local-host") }),
    ).toBe(false);
  });

  it("follows an honoured composer pin over the local computer", () => {
    cloudServesWhileLocalConnects();
    useSurfaceHostSelectionStore.setState({
      selections: { [composerSurfaceKey(browserTabId())]: "pinned-host" },
    });
    render(<LandingDraftMirrorMount />);

    expect(landingPlacementHostId()).toBe("pinned-host");
  });

  it("stays local when the order for a new task names an awake sandbox", () => {
    cloudServesWhileLocalConnects();
    accountFactsOverride.current = accountFacts({
      hosts: [sandboxOption("own-sandbox", "awake", "me", false)],
      servingHostId: null,
      unleased: [],
    });
    render(<LandingDraftMirrorMount />);

    expect(readComposerHostIdSnapshot(null)).toBe("own-sandbox");
    expect(landingPlacementHostId()).toBe("local-host");
  });
});

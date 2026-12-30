import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  hostSandboxStateWord,
  type HostListItem,
  type HostOwnerPrincipal,
  type HostProfile,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type {
  SandboxCost,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { StopElsewhere } from "@/hooks/sandboxes/__tests__/stop-elsewhere";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  sandboxCostFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";

const HOST_ID = "host-sbx-1";
const VIEWER = "user-viewer";
const TEAM: HostOwnerPrincipal = { kind: "team", id: "team-a", name: "Alpha" };
const PERSONAL_OWNER: HostOwnerPrincipal = { kind: "user", id: VIEWER };

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  entry: null as RemoteHostDirectoryEntry | null,
  list: null as { sandboxes: readonly SandboxSummary[] } | null,
  costs: null as { sandboxes: readonly SandboxCost[] } | null,
}));

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-sbx-1",
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => mocks.entry,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxRow: (field: "hostId" | "id", id: string | null) =>
    mocks.list?.sandboxes.find((row) => row[field] === id),
  useSandboxRows: () => ({ data: mocks.list?.sandboxes ?? null }),
  useSandboxListAnswered: () => ({ data: true }),
  listedSandboxState: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-costs-query", () => ({
  useSandboxCosts: () => ({ data: mocks.costs }),
  useCachedSandboxCosts: () => mocks.costs ?? null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ refreshHostFleet: vi.fn() }),
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/lib/host/fleet-refresh", () => ({ requestFleetRefresh: vi.fn() }));
vi.mock("@/lib/auth-error-toast", () => ({ toastFromAuthError: vi.fn() }));

import {
  sandboxFrozenLine,
  sandboxTeamFrozenLine,
} from "@/components/hosts/sandbox-card-model";
import { SANDBOX_OUT_OF_CREDITS } from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxTileStateFrame } from "@/components/hosts/sandbox-tile-state-frame";
import { sandboxFrozenClock } from "@/lib/sandboxes/sandbox-row-lines";

/**
 * The tile overlay's Resume or Start on a TEAM sandbox asks before it bills
 * the opener; a team pod and a personal sandbox do not ask. A frozen team
 * sandbox's overlay names the team's bundle when credits run out.
 */

/** The registry row as the host list reports it, `owner` included. */
function setEntry(input: {
  readonly state: HostSandboxState;
  readonly frozen: boolean;
  readonly owner: HostOwnerPrincipal | undefined;
  readonly profile: HostProfile;
  readonly summary: Partial<SandboxSummary>;
}): void {
  const item: HostListItem = {
    hostId: HOST_ID,
    displayName: "build-box",
    platform: "linux",
    kind: "sandbox",
    publicKey: "pk-1",
    createdAt: "2026-10-01T00:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: "2026-10-09T00:00:00.000Z",
    },
    updatePolicy: "manual",
    sandboxState: input.state,
    sandboxFrozen: input.frozen,
    profile: input.profile,
    ...(input.owner === undefined ? {} : { owner: input.owner }),
  };
  mocks.entry = hostListItemToDirectoryEntry(item, "wss://relay.example.test");
  mocks.list = {
    sandboxes: [
      sandboxSummaryFixture({
        id: "sbx_1",
        hostId: HOST_ID,
        state: input.state,
        frozen: input.frozen,
        ...input.summary,
      }),
    ],
  };
}

/** `beside` shares the frame's QueryClient, as another surface would. */
function renderFrame(beside: ReactNode): void {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <SandboxTileStateFrame staysOpen={false}>
        <textarea data-testid="tile-body" />
      </SandboxTileStateFrame>
      {beside}
    </QueryClientProvider>,
  );
}

function overlayParagraph(
  overlay: HTMLElement,
  index: number,
): HTMLParagraphElement {
  const paragraphs = overlay.querySelectorAll("p");
  if (index < 0 || index >= paragraphs.length) {
    throw new Error("expected an overlay paragraph");
  }
  return paragraphs[index];
}

beforeEach(() => {
  mocks.binding = createFakeSandboxBinding();
  mocks.entry = null;
  mocks.list = null;
  mocks.costs = null;
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => (hostId === HOST_ID ? mocks.entry : null),
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "viewer" },
  });
});
afterEach(() => {
  cleanup();
  resetHostConnectionRegistryForTest();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("<SandboxTileStateFrame /> wake on a team sandbox", () => {
  it.each([
    ["suspended", "resume"],
    ["stopped", "start"],
  ] as const)(
    "runs the %s team sandbox's verb at once, with no confirm",
    async (state, verb) => {
      setEntry({
        state,
        frozen: false,
        owner: TEAM,
        profile: "agent",
        summary: {},
      });
      renderFrame(null);

      fireEvent.click(screen.getByTestId("sandbox-tile-overlay-wake"));

      await waitFor(() => {
        expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledWith(
          "sbx_1",
          verb,
          { gesture: null, answerOnceRecorded: true },
          expect.any(Number),
        );
      });
      expect(screen.queryByTestId("team-wake-confirm")).toBeNull();
    },
  );

  it("runs a team pod's Start at once", async () => {
    setEntry({
      state: "released",
      frozen: false,
      owner: TEAM,
      profile: "automation",
      summary: { kind: "automation" },
    });
    renderFrame(null);

    fireEvent.click(screen.getByTestId("sandbox-tile-overlay-wake"));

    await waitFor(() => {
      expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledWith(
        "sbx_1",
        "start",
        { gesture: null, answerOnceRecorded: true },
        expect.any(Number),
      );
    });
  });
});

describe("<SandboxTileStateFrame /> a team pod's failure from another surface", () => {
  it("says nothing of a pod's failed Stop on the overlay, which offers only Start, and gives it no Retry", async () => {
    mocks.binding?.auth.runSandboxVerb.mockResolvedValue(
      refusal(409, "sandbox_busy"),
    );
    setEntry({
      state: "released",
      frozen: false,
      owner: TEAM,
      profile: "automation",
      summary: { kind: "automation" },
    });
    renderFrame(<StopElsewhere sandboxId="sbx_1" />);
    fireEvent.click(screen.getByRole("button", { name: "Stop elsewhere" }));
    await screen.findByRole("button", { name: "Stop elsewhere failed" });

    expect(screen.getByTestId("sandbox-tile-overlay-wake").textContent).toBe(
      "Start",
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });
});

describe("<SandboxTileStateFrame /> frozen team sandbox", () => {
  const ADA = { userId: "user-ada", displayName: "Ada Lovelace" };

  it("names the team's bundle instead of personal credits, and offers no wake", () => {
    setEntry({
      state: "suspended",
      frozen: true,
      owner: TEAM,
      profile: "agent",
      summary: { wakePayer: ADA },
    });
    renderFrame(null);

    const overlay = screen.getByTestId("sandbox-tile-overlay");
    expect(overlay.getAttribute("data-kind")).toBe("frozen");
    const cause = `${hostSandboxStateWord("suspended")} · ${sandboxTeamFrozenLine("Alpha")}`;
    expect(overlayParagraph(overlay, 0).textContent).toBe(cause);
    expect(overlay.textContent).toBe(cause);
    expect(overlay.querySelectorAll("p")).toHaveLength(1);
    expect(screen.queryByTestId("sandbox-tile-overlay-wake")).toBeNull();
  });

  it("adds the destroy day when the server sends frozenAt", () => {
    const frozenAt = new Date(2026, 8, 1, 12).getTime();
    setEntry({
      state: "suspended",
      frozen: true,
      owner: TEAM,
      profile: "agent",
      summary: { wakePayer: ADA, frozenAt },
    });
    renderFrame(null);
    const overlay = screen.getByTestId("sandbox-tile-overlay");
    expect(overlayParagraph(overlay, 0).textContent).toBe(
      `${hostSandboxStateWord("suspended")} · ${sandboxTeamFrozenLine("Alpha")}`,
    );
    const clock = sandboxFrozenClock(frozenAt);
    if (clock === null) throw new Error("expected a removal clock");
    expect(overlayParagraph(overlay, 1).textContent).toBe(clock);
  });

  it("names the kept files between the team's line and the destroy day", () => {
    const frozenAt = new Date(2026, 8, 1, 12).getTime();
    setEntry({
      state: "suspended",
      frozen: true,
      owner: TEAM,
      profile: "agent",
      summary: { wakePayer: ADA, frozenAt },
    });
    mocks.costs = {
      sandboxes: [sandboxCostFixture({ keptFilesMillicredits: 1_221 })],
    };
    renderFrame(null);

    expect(
      Array.from(
        screen.getByTestId("sandbox-tile-overlay").querySelectorAll("p"),
        (paragraph) => paragraph.textContent,
      ),
    ).toEqual([
      `${hostSandboxStateWord("suspended")} · ${sandboxTeamFrozenLine("Alpha")}`,
      "Kept files $1.23.",
      sandboxFrozenClock(frozenAt),
    ]);
  });

  it("names the team when the sandbox list has no row for the host", () => {
    const state: HostSandboxState = "suspended";
    setEntry({
      state,
      frozen: true,
      owner: TEAM,
      profile: "agent",
      summary: { wakePayer: ADA },
    });
    mocks.list = { sandboxes: [] };
    renderFrame(null);
    const overlay = screen.getByTestId("sandbox-tile-overlay");
    expect(overlayParagraph(overlay, 0).textContent).toBe(
      `${hostSandboxStateWord(state)} · ${sandboxTeamFrozenLine("Alpha")}`,
    );
    expect(overlay.querySelectorAll("p")).toHaveLength(1);
  });

  it("keeps the personal credits line on a frozen sandbox whose row names the person as its owner", () => {
    setEntry({
      state: "suspended",
      frozen: true,
      owner: PERSONAL_OWNER,
      profile: "agent",
      summary: { wakePayer: ADA },
    });
    renderFrame(null);
    const overlay = screen.getByTestId("sandbox-tile-overlay");
    const cause = `${hostSandboxStateWord("suspended")} · ${sandboxFrozenLine(null)}`;
    expect(overlayParagraph(overlay, 0).textContent).toBe(cause);
    expect(overlay.textContent).toBe(cause);
    expect(overlay.querySelectorAll("p")).toHaveLength(1);
  });

  it("tells no remedy, and names no account, on a frozen sandbox whose row has no owner", () => {
    setEntry({
      state: "suspended",
      frozen: true,
      owner: undefined,
      profile: "agent",
      summary: { wakePayer: ADA },
    });
    renderFrame(null);
    const overlay = screen.getByTestId("sandbox-tile-overlay");
    expect(overlay.textContent).toBe(
      `${hostSandboxStateWord("suspended")} · ${SANDBOX_OUT_OF_CREDITS}`,
    );
    expect(overlay.textContent).not.toContain("Top up to resume");
    expect(overlay.querySelectorAll("p")).toHaveLength(1);
  });

  it("tells no remedy, and no empty team name, on a frozen team sandbox whose name is not on its row yet", () => {
    setEntry({
      state: "suspended",
      frozen: true,
      owner: TEAM,
      profile: "agent",
      summary: { wakePayer: ADA },
    });
    if (mocks.entry === null) throw new Error("expected a row");
    const { sandbox } = mocks.entry;
    if (sandbox === null) throw new Error("expected sandbox facts");
    mocks.entry = {
      ...mocks.entry,
      sandbox: { ...sandbox, ownerTeamName: null },
    };
    renderFrame(null);
    const overlay = screen.getByTestId("sandbox-tile-overlay");
    expect(overlay.textContent).toBe(
      `${hostSandboxStateWord("suspended")} · ${SANDBOX_OUT_OF_CREDITS}`,
    );
    expect(overlay.textContent).not.toContain("Top up to resume");
    expect(overlay.textContent).not.toContain("'s bundle is out");
  });
});

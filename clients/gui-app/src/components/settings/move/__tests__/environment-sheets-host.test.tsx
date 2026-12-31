import { OnePlanMoveDialog } from "@/components/settings/move/one-plan/one-plan-move-dialog";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentItemStatus,
  EnvironmentReviewResponseV12,
  EnvironmentStatusResponseV14,
} from "@traycer/protocol/host/environment-schemas";
import { EnvironmentSheetsHost } from "@/components/settings/move/environment-sheets-host";
import type { ThisComputer } from "@/components/settings/move/this-computer";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useRetrospectiveSheetStore } from "@/stores/settings/retrospective-sheet-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { emptyHostDirectory } from "@/lib/host/__tests__/empty-host-directory-fixture";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import type { OpenSettingsModalOpts } from "@/stores/tabs/use-system-tab-modal";
import {
  createFakeEnvironmentCloudAuth,
  createFakeEnvironmentCloudTransport,
  createFakeRunnerHost,
  jsonEnvironmentAnswer,
} from "../../../../../__tests__/create-fake-runner-host";

// The host directory is the boundary: which computer this is, and the client
// that names a host id. The reads and the sheet stay real.
const directory = vi.hoisted(
  (): {
    computer: ThisComputer;
    client: HostClient<HostRpcRegistry> | null;
  } => ({
    computer: { hostId: null, hostName: "this computer", client: null },
    client: null,
  }),
);
vi.mock("@/components/settings/move/this-computer", () => ({
  useThisComputer: (): ThisComputer => directory.computer,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (): HostClient<HostRpcRegistry> | null =>
    directory.client,
  useHostDirectoryEntryForHostId: () => null,
}));

// Personal's id and its holds are the app's own calls to authn on the
// person's sign-in: the binding's `auth` lists Personal and answers the
// review, and the cloud reads wait for the signed-in viewer.
const authnMock = vi.hoisted((): { auth: unknown } => ({ auth: null }));
const fakeDirectory = {
  ...emptyHostDirectory(),
  list: () => Promise.resolve([]),
  getLocalEntry: () => null,
};
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: authnMock.auth, directory: fakeDirectory }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

// Whose computer the window's host is: the registry's answer, as the app reads it.
vi.mock("@/hooks/environment/use-window-host-is-team-computer", () => ({
  useWindowHostOwnership: () => "not-team",
  usePhysicalHostOwnership: () => "not-team",
}));

vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >();
    const { hostScopeFixture, hostScopeOptionFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    return {
      ...actual,
      useNamedHostScope: () =>
        hostScopeFixture({
          status: "ready",
          host: hostScopeOptionFixture({
            hostId: "old",
            name: "Old laptop",
          }),
        }),
    };
  },
);

// Only the legacy sheet needs the host runtime this suite does not mount.
vi.mock("@/components/settings/move-sheet", () => ({
  MoveSheet: () => null,
}));

const SHARED = environmentStatusFixture({
  planes: { records: "shared_unrecorded", broker: "local", room: "local" },
});

function review(shownAt: number | null): EnvironmentReviewResponseV12 {
  return {
    entries: [],
    shownAt,
    acknowledgedAt: null,
    evidence: { version: "1.5.2", at: Date.UTC(2026, 9, 14, 12) },
  };
}

interface Reads {
  readonly status: number;
  readonly review: number;
  readonly recorded: string[];
}

const PERSONAL: EnvironmentDescriptorV11 = {
  environmentId: "env-personal",
  ownerKind: "user",
  ownerId: "user-me",
  roomId: "room-personal",
  label: "Personal",
  effectiveRole: "owner",
  kind: "personal",
  hostCount: 1,
  providerHandle: null,
};

/** Authn lists Personal and holds nothing for the person to choose. */
function personalSignIn(): void {
  authnMock.auth = createFakeEnvironmentCloudAuth({
    listEnvironments: () =>
      Promise.resolve({
        kind: "ok" as const,
        list: { environments: [PERSONAL] },
      }),
    transport: createFakeEnvironmentCloudTransport({
      environments: () => [PERSONAL],
      onRequest: (request) =>
        request.method === "GET" &&
        new URL(request.url).pathname.endsWith("/review")
          ? jsonEnvironmentAnswer({ review: { hosts: [], needsYou: [] } })
          : null,
    }),
  });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "user-me" },
  });
}

function thisComputerAnswering(
  status: EnvironmentStatusResponseV14,
  shownAt: number | null,
): Reads {
  const reads: { status: number; review: number; recorded: string[] } = {
    status: 0,
    review: 0,
    recorded: [],
  };
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "environment.status": () => {
      reads.status += 1;
      return status;
    },
    "environment.review": () => {
      reads.review += 1;
      return review(shownAt);
    },
    "environment.review.record": (request) => {
      reads.recorded.push(request.event);
      return { outcome: "recorded" };
    },
    "host.effectiveSettings.read": () => new Promise(() => undefined),
  };
  const { client } = buildEnvironmentClient({ hostId: "old", handlers });
  recordNegotiatedHostManifest("old", {
    "environment.status": { major: 1, minor: 1 },
    "environment.review": { major: 1, minor: 2 },
    "environment.review.record": { major: 1, minor: 0 },
  });
  directory.computer = { hostId: "old", hostName: "Old laptop", client };
  directory.client = client;
  personalSignIn();
  return reads;
}

function renderHost(): void {
  render(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <OnePlanMoveDialog />
        <EnvironmentSheetsHost />
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
}

beforeEach(() => {
  useRetrospectiveSheetStore.setState({
    target: null,
    open: false,
    checkedHostIds: new Set(),
  });
  useOnePlanMoveStore.setState({
    request: null,
    keptLocalHostIds: new Set(),
    keptLocalByAccount: {},
  });
});

afterEach(() => {
  cleanup();
  useOnePlanMoveStore.setState({
    request: null,
    keptLocalHostIds: new Set(),
    keptLocalByAccount: {},
  });
  authnMock.auth = null;
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  setSystemTabModalApi(null);
  resetNegotiatedManifests();
  directory.computer = {
    hostId: null,
    hostName: "this computer",
    client: null,
  };
  directory.client = null;
});

describe("<EnvironmentSheetsHost /> show-once", () => {
  it.each([1, 2])(
    "opens the retrospective and records shown once with environment.status@1.%i",
    async (minor) => {
      const reads = thisComputerAnswering(SHARED, null);
      recordNegotiatedHostManifest("old", {
        "environment.status": { major: 1, minor },
        "environment.review": { major: 1, minor: 2 },
        "environment.review.record": { major: 1, minor: 0 },
      });
      renderHost();

      expect(await screen.findByTestId("retrospective-sheet")).toBeTruthy();
      await waitFor(() => expect(reads.recorded).toEqual(["shown"]));
      expect(useRetrospectiveSheetStore.getState().target).toEqual({
        hostId: "old",
        hostName: "Old laptop",
      });
    },
  );

  it("opens nothing once the review says it was shown", async () => {
    const reads = thisComputerAnswering(SHARED, Date.UTC(2026, 9, 15, 12));
    renderHost();

    await waitFor(() =>
      expect(
        useRetrospectiveSheetStore.getState().checkedHostIds.has("old"),
      ).toBe(true),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("retrospective-sheet")).toBeNull();
    expect(reads.recorded).toEqual([]);
  });

  it("opens nothing for a computer with no plane shared by an earlier version", async () => {
    const reads = thisComputerAnswering(
      environmentStatusFixture({
        planes: { records: "local", broker: "local", room: "local" },
      }),
      null,
    );
    renderHost();

    await waitFor(() =>
      expect(
        useRetrospectiveSheetStore.getState().checkedHostIds.has("old"),
      ).toBe(true),
    );
    expect(screen.queryByTestId("retrospective-sheet")).toBeNull();
    expect(reads.recorded).toEqual([]);
  });
});

describe("<EnvironmentSheetsHost /> inventory links", () => {
  it("closes the sheet and asks Settings for the linked page", async () => {
    const smtpPassword: EnvironmentItemStatus = {
      kind: "secret",
      key: "NOTIFICATION_SMTP_PASSWORD",
      os: "macos",
      desiredRevision: 1,
      status: "applied",
      code: "ok",
      args: { exitStatus: null, stage: null, durationMs: null, kind: null },
      brokerEnforced: null,
      minimumHostVersion: null,
      appliedAs: null,
    };
    thisComputerAnswering(
      environmentStatusFixture({
        planes: {
          records: "shared_unrecorded",
          broker: "local",
          room: "local",
        },
        items: [smtpPassword],
      }),
      Date.UTC(2026, 9, 15, 12),
    );
    const opened: OpenSettingsModalOpts[] = [];
    setSystemTabModalApi({
      active: null,
      openSettings: (opts) => {
        opened.push(opts);
      },
      openHistory: () => undefined,
      close: () => undefined,
      setSection: () => undefined,
      isOverlayActive: () => false,
    });
    renderHost();
    act(() => {
      useRetrospectiveSheetStore
        .getState()
        .openSheet({ hostId: "old", hostName: "Old laptop" });
    });

    fireEvent.click(
      await screen.findByTestId("retrospective-link-secrets:secret"),
    );

    expect(opened.map((opts) => opts.section)).toEqual(["secrets"]);
    await waitFor(() => {
      expect(useRetrospectiveSheetStore.getState().open).toBe(false);
    });
  });
});

describe("<EnvironmentSheetsHost /> hand-offs from the retrospective sheet", () => {
  function openRetrospective(): void {
    thisComputerAnswering(SHARED, Date.UTC(2026, 9, 15, 12));
    recordNegotiatedHostManifest("old", {
      "environment.status": { major: 1, minor: 1 },
      "environment.review": { major: 1, minor: 2 },
      "environment.review.record": { major: 1, minor: 0 },
      "host.effectiveSettings.read": { major: 1, minor: 0 },
      "environment.move.execute": { major: 1, minor: 0 },
    });
    renderHost();
    act(() => {
      useRetrospectiveSheetStore
        .getState()
        .openSheet({ hostId: "old", hostName: "Old laptop" });
    });
  }

  it("Move to Personal closes the retrospective sheet and opens the move dialog", async () => {
    openRetrospective();

    fireEvent.click(
      await screen.findByTestId("retrospective-move-to-personal"),
    );

    expect(
      await screen.findByRole("dialog", {
        name: /^Move .+ to Personal$/u,
        description: "Reading what this move changes…",
      }),
    ).toBeTruthy();
    expect(useOnePlanMoveStore.getState().request).toEqual({
      hostId: "old",
      from: "local",
      to: { kind: "personal" },
      picked: null,
      opening: 1,
    });
    await waitFor(() => {
      expect(useRetrospectiveSheetStore.getState().open).toBe(false);
    });
  });

  it("Stop using Personal closes the retrospective sheet and shows the stop sheet", async () => {
    openRetrospective();

    fireEvent.click(await screen.findByTestId("retrospective-stop-sharing"));

    expect(await screen.findByTestId("stop-sharing-sheet")).toBeTruthy();
    await waitFor(() => {
      expect(useRetrospectiveSheetStore.getState().open).toBe(false);
    });
  });
});

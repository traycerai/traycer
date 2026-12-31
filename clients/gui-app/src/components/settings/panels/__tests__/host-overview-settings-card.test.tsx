import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState, type ReactNode, type RefObject } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  EnvironmentStatusResponseV14,
  SetupAttempt,
} from "@traycer/protocol/host/environment-schemas";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentMoveStopPreviewResponseV11,
  EnvironmentMoveStopRequestV12,
} from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  fakeEnvironmentCloud,
  type FakeEnvironmentCloud,
} from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { EnvironmentDescriptor } from "@traycer/protocol/host/environment/contracts";
import {
  HostOverviewPageContext,
  type HostOverviewPageContextValue,
} from "@/components/settings/hosts/host-overview-page-context";
import {
  hostSettingsCardState,
  hostSettingsRowModel,
} from "@/components/settings/panels/host-overview-settings-card-model";
import {
  HostOverviewSettingsCard,
  type RailFollowOwner,
} from "@/components/settings/panels/host-overview-settings-card";
import { WithReceipt } from "@/components/settings/panels/__tests__/ownership-receipt-test-support";
import { moveDiagnosticsExport } from "@/components/settings/move/move-diagnostics-export";
import {
  moveHasStopped,
  moveIsRunning,
} from "@/lib/environment/move-in-progress";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  itemStatusFixture,
  pendingUploadFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useRetrospectiveSheetStore } from "@/stores/settings/retrospective-sheet-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  GIVE_ATTEMPT_ID,
  GIVE_PLAN_HASH,
  GIVE_TEAM_ID,
  giveMoveStatus as sharedGiveMoveStatus,
} from "@/components/settings/panels/__tests__/team-give-test-support";
import { overviewHostDirectoryFixture } from "@/components/settings/panels/__tests__/host-overview-test-support";

const hostBindingMock = vi.hoisted(
  (): {
    current: {
      readonly auth: unknown;
      readonly directory: {
        readonly refresh: () => Promise<void>;
        readonly getLocalHostId: () => string | null;
        readonly onChange: (listener: () => void) => {
          readonly dispose: () => void;
        };
      };
      readonly hostClient?: HostClient<HostRpcRegistry>;
    } | null;
  } => ({ current: null }),
);
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => hostBindingMock.current,
    useHostClient: () => {
      const binding = hostBindingMock.current;
      if (binding?.hostClient === undefined)
        throw new Error("Host client is unavailable");
      return binding.hostClient;
    },
  };
});

// The upgrade card counts the window's hosts through the scope, which needs a
// runner host this suite does not mount.
vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const { hostScopeFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    const scope = hostScopeFixture({});
    return {
      ...(await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >()),
      useHostScopeFor: () => scope,
    };
  },
);

// Through the binding's id-pinned requester: the hook's own `useHostClient()` needs
// a runtime provider.
vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const { resolveNamedHostClient } =
    await import("@/lib/host/binding-host-client");
  return {
    useHostClientForHostId: (hostId: string | null) => {
      const hostClient = hostBindingMock.current?.hostClient;
      return hostId === null || hostClient === undefined
        ? null
        : resolveNamedHostClient({ hostClient }, hostId);
    },
  };
});

// The drawer itself has a separate suite; keep its controls real so dated
// lines remain covered through the Details action.
vi.mock("@/components/settings/details/settings-details-button", () => ({
  SettingsDetailsButton: (props: { readonly controls: ReactNode }) => {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Details
        </button>
        {open ? <div data-testid="details-dialog">{props.controls}</div> : null}
      </>
    );
  },
  SettingsDetailsDialog: (props: {
    readonly open: boolean;
    readonly initialTab: string;
    readonly controls: ReactNode;
  }) =>
    props.open ? (
      <div data-testid="details-dialog" data-tab={props.initialTab}>
        {props.controls}
      </div>
    ) : null,
}));
interface DetailsSubjectFixture {
  readonly environmentId: string;
  readonly kind: "host_settings";
  readonly key: string;
}
const BOUND_SUBJECT: DetailsSubjectFixture = {
  environmentId: "env-a",
  kind: "host_settings",
  key: "old",
};
const detailsMock = vi.hoisted(
  (): { subject: DetailsSubjectFixture | null } => ({ subject: null }),
);
vi.mock(
  "@/components/settings/details/use-host-settings-details-subject",
  () => ({ useHostSettingsDetailsSubject: () => detailsMock.subject }),
);
const poolMock = vi.hoisted((): { readsPool: boolean } => ({
  readsPool: false,
}));
vi.mock(
  "@/hooks/environment/use-host-environment-bindings-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-host-environment-bindings-query")
    >()),
    readsHostBindingsFromPool: () => poolMock.readsPool,
  }),
);
const saveMock = vi.hoisted(() => ({
  saveBlobToDisk:
    vi.fn<
      (blob: Blob, suggestedName: string, fileSave: unknown) => Promise<null>
    >(),
}));
vi.mock("@/lib/files/save-blob-to-disk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/files/save-blob-to-disk")>()),
  saveBlobToDisk: saveMock.saveBlobToDisk,
}));
let authnFixture: FakeEnvironmentCloud;
let giveOwnerRead: (hostId: string) => Promise<HostOwnershipResult>;
let directoryAnswer: EnvironmentDirectoryResult;
let directoryQueue: EnvironmentDirectoryResult[];
let roleAnswers: Map<string, string | null>;

const ACCEPTED_AT = Date.UTC(2026, 9, 20, 12);
const STOPPED_AT = Date.UTC(2026, 9, 21, 12);
// A dated line leaves the year out only while it is the current one.
const DATED_LINES_READ_AT = Date.UTC(2026, 9, 22, 12);
const PERSONAL_BINDING: EnvironmentHostBinding = {
  hostId: "old",
  environment: {
    environmentId: "personal",
    ownerKind: "user",
    ownerId: "user-a",
    roomId: "room-a",
    label: "Personal",
  },
  explicit: false,
  enrolledByUserId: null,
  canUnbind: false,
};
const TEAM_BINDING: EnvironmentHostBinding = {
  hostId: "old",
  environment: {
    environmentId: "team",
    ownerKind: "organization",
    ownerId: "org-a",
    roomId: "room-team",
    label: "Designers",
  },
  explicit: true,
  enrolledByUserId: "user-a",
  canUnbind: true,
};
const CURRENT_USER: HostOwnerPrincipal = { kind: "user", id: "user-a" };
const GIVE_HOST_ID = "8f0c2a4e-5b1d-4c3e-9a7f-1e2d3c4b5a60";
const GIVE_ENVIRONMENT_ID = "team-admin";
function giveMoveStatus(
  state: "running" | "needs_person" | "done",
  attemptId: string,
): EnvironmentStatusResponseV14 {
  return sharedGiveMoveStatus(state, attemptId, {
    kind: "team",
    environmentId: GIVE_ENVIRONMENT_ID,
    teamId: GIVE_TEAM_ID,
  });
}

const GIVE_DIRECTORY_ROW: EnvironmentDescriptor = {
  environmentId: GIVE_ENVIRONMENT_ID,
  ownerKind: "organization",
  ownerId: GIVE_TEAM_ID,
  roomId: "room-admin",
  label: "Admin team",
};

interface CardRenderOptions {
  readonly binding: EnvironmentHostBinding;
  readonly retrySupported: boolean;
  readonly owner: HostOwnerPrincipal | null;
  readonly isLocalMachine: boolean;
  readonly hostId?: string;
  readonly previewLocalFactsSupported?: boolean;
  readonly statusController?: CardStatusController;
  readonly pageContext?: HostOverviewPageContextValue | null;
}

interface CardStatusController {
  update: (status: EnvironmentStatusResponseV14) => void;
}

function setEnvironmentDirectory(
  rows: readonly EnvironmentDescriptor[],
  roles: readonly (readonly [string, string | null])[],
): void {
  directoryAnswer = { kind: "ok", list: { environments: [...rows] } };
  roleAnswers = new Map(roles);
  useAuthStore.setState({
    shareableTeams: rows
      .filter((row) => row.ownerKind === "organization")
      .map((row) => ({
        teamId: row.ownerId,
        slug: row.label.toLowerCase().replaceAll(" ", "-"),
        avatarUrl: null,
      })),
  });
}

/**
 * The card over a fake host that negotiated the redesign's methods, so the
 * dated lines, Stop using Personal and the retrospective run their real reads.
 */
function renderCard(
  status: EnvironmentStatusResponseV14,
  handlers: MockHandlerMap<HostRpcRegistry>,
): QueryClient {
  return renderCardWithRetry(status, handlers, true);
}

function renderCardWithRetry(
  status: EnvironmentStatusResponseV14,
  handlers: MockHandlerMap<HostRpcRegistry>,
  retrySupported: boolean,
): QueryClient {
  return renderCardWithBinding(status, handlers, {
    binding: PERSONAL_BINDING,
    retrySupported,
    owner: null,
    isLocalMachine: false,
    previewLocalFactsSupported: true,
  });
}

function renderCardWithBinding(
  status: EnvironmentStatusResponseV14,
  handlers: MockHandlerMap<HostRpcRegistry>,
  options: CardRenderOptions,
): QueryClient {
  const hostId = options.hostId ?? "old";
  const { client, spine } = buildEnvironmentClient({ hostId, handlers });
  const binding = hostBindingMock.current;
  if (binding === null) throw new Error("Host binding is unavailable");
  hostBindingMock.current = { ...binding, hostClient: spine };
  recordNegotiatedHostManifest(hostId, {
    "environment.status": { major: 1, minor: 3 },
    "environment.review": { major: 1, minor: 1 },
    "environment.review.record": { major: 1, minor: 0 },
    "environment.move.stopPreview": { major: 1, minor: 0 },
    "environment.move.stop": { major: 1, minor: 0 },
    "environment.move.plan": { major: 2, minor: 0 },
    "environment.move.stage": { major: 1, minor: 0 },
    "environment.move.start": { major: 1, minor: 0 },
    "environment.setup.attempts": { major: 1, minor: 0 },
    ...(options.previewLocalFactsSupported === true
      ? { "environment.previewLocalFacts": { major: 1, minor: 0 } }
      : {}),
    ...(options.retrySupported
      ? { "environment.setup.retry": { major: 1, minor: 0 } }
      : {}),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const railFollowRef: RefObject<RailFollowOwner | null> = { current: null };
  const cardTree = (cardStatus: EnvironmentStatusResponseV14) => (
    <QueryClientProvider client={queryClient}>
      <HostOverviewPageContext.Provider value={options.pageContext ?? null}>
        <WithReceipt>
          {(receipt) => (
            <HostOverviewSettingsCard
              client={client}
              hostId={hostId}
              hostName="Old laptop"
              status={cardStatus}
              binding={
                options.binding.hostId === hostId
                  ? options.binding
                  : { ...options.binding, hostId }
              }
              owner={options.owner}
              isLocalMachine={options.isLocalMachine}
              receipt={receipt}
              railFollowRef={railFollowRef}
            />
          )}
        </WithReceipt>
      </HostOverviewPageContext.Provider>
    </QueryClientProvider>
  );
  const view = render(cardTree(status));
  if (options.statusController !== undefined) {
    options.statusController.update = (nextStatus) =>
      view.rerender(cardTree(nextStatus));
  }
  return queryClient;
}

function renderCardOnThisComputer(
  status: EnvironmentStatusResponseV14,
  handlers: MockHandlerMap<HostRpcRegistry>,
): QueryClient {
  return renderCardWithBinding(status, handlers, {
    binding: PERSONAL_BINDING,
    retrySupported: true,
    owner: CURRENT_USER,
    isLocalMachine: true,
    previewLocalFactsSupported: true,
  });
}

beforeEach(() => {
  giveOwnerRead = (hostId) =>
    Promise.resolve({
      kind: "ok",
      host: {
        hostId,
        owner: { kind: "team", id: GIVE_TEAM_ID, name: "Admin team" },
        kind: "personal",
        sharingGeneration: null,
        environmentId: null,
      },
    });
  detailsMock.subject = BOUND_SUBJECT;
  poolMock.readsPool = false;
  saveMock.saveBlobToDisk.mockReset();
  saveMock.saveBlobToDisk.mockResolvedValue(null);
  directoryAnswer = { kind: "ok", list: { environments: [] } };
  directoryQueue = [];
  roleAnswers = new Map();
  authnFixture = fakeEnvironmentCloud((request) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/settings-summary"))
      return { status: 404, body: { code: "FST_ERR_NOT_FOUND" } };
    if (path.endsWith("/hosts"))
      return { status: 200, body: { hosts: [{ purgePending: false }] } };
    if (path.endsWith("/members")) {
      const environmentId = path.split("/").at(-2) ?? "";
      return {
        status: 200,
        body: {
          viewer: { effectiveRole: roleAnswers.get(environmentId) ?? null },
        },
      };
    }
    if (path.endsWith("/move-acceptances"))
      return {
        status: 201,
        body: { acceptanceId: "a7b8c9d0-e1f2-4a3b-8c5d-6e7f8091a2b3" },
      };
    throw new Error(
      `Unexpected environment request: ${request.method} ${path}`,
    );
  });
  hostBindingMock.current = {
    auth: {
      currentAuthEra: () => ({
        identity: "user-a",
        credentialGeneration: 1,
      }),
      getRequestContextProvider: () => ({
        onChange: () => () => undefined,
        onBearerRotated: () => () => undefined,
        onSessionVerified: () => () => undefined,
      }),
      readHostOwnership: (hostId: string) => giveOwnerRead(hostId),
      environmentCloud: () => authnFixture.cloud,
      listEnvironments: () =>
        Promise.resolve(directoryQueue.shift() ?? directoryAnswer),
    },
    directory: {
      ...overviewHostDirectoryFixture(),
      refresh: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    },
  };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "user" },
    shareableTeams: [],
  });
  useOnePlanMoveStore.setState({ request: null });
  useRetrospectiveSheetStore.setState({ target: null, open: false });
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  resetNegotiatedManifests();
  hostBindingMock.current = null;
  useAuthStore.getState().setSignedOut();
});

describe("<HostOverviewSettingsCard />", () => {
  it("lets the owner cancel the pending join at the generation shown", async () => {
    const keep = Promise.withResolvers<void>();
    let wanted = true;
    authnFixture = fakeEnvironmentCloud(async (req) => {
      if (req.method === "POST") {
        await keep.promise;
        wanted = false;
      }
      return {
        status: 200,
        body: { state: wanted ? "wanted" : "local", generation: 8 },
      };
    });
    renderCard(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
      }),
      {},
    );
    await screen.findByText("Joins Personal when it's back online");
    expect(
      screen.queryByRole("button", { name: "Move to Personal…" }),
    ).toBeNull();
    const button = screen.getByRole("button", { name: "Keep it local" });
    fireEvent.click(button);
    await within(button).findByTestId("keep-local-progress");
    expect(button.hasAttribute("disabled")).toBe(true);
    keep.resolve();
    await screen.findByRole("button", { name: "Move to Personal…" });
    expect(
      authnFixture.requests.filter((req) => req.method === "POST"),
    ).toMatchObject([
      {
        url: "https://authn.test/api/v3/hosts/old/team-release/keep-local",
        body: { generation: 8 },
      },
    ]);
  });
  it("keeps a confirmed join through an older server read and trusts cancellation itself", async () => {
    let first = true;
    authnFixture = fakeEnvironmentCloud((req) => {
      if (req.method === "POST")
        return { status: 200, body: { state: "local", generation: 8 } };
      if (!first) return { status: 404, body: null };
      first = false;
      return { status: 200, body: { state: "wanted", generation: 8 } };
    });
    const client = renderCard(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
      }),
      {},
    );
    await screen.findByText("Joins Personal when it's back online");
    await act(async () => {
      await client.refetchQueries({ queryKey: ["auth", "claim-placement"] });
    });
    expect(
      client
        .getQueriesData({ queryKey: ["auth", "claim-placement"] })
        .map(([, value]) => value),
    ).toEqual([{ state: "wanted", generation: 8 }]);
    fireEvent.click(screen.getByRole("button", { name: "Keep it local" }));
    await screen.findByRole("button", { name: "Move to Personal…" });
    expect(
      authnFixture.requests.filter((req) => req.method === "POST"),
    ).toHaveLength(1);
  });
  it("returns a refused join to the ordinary Personal move", async () => {
    authnFixture = fakeEnvironmentCloud({
      status: 200,
      body: { state: "refused", generation: 8 },
    });
    renderCard(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
      }),
      {},
    );
    await screen.findByText(
      "This computer is yours, but it couldn't join Personal. It's local for now.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Move to Personal…" }));
    expect(useOnePlanMoveStore.getState().request).toMatchObject({
      hostId: "old",
      from: "local",
      to: { kind: "personal" },
    });
  });

  it("shows the host name and its detail while awaiting, and Move to Personal opens the move dialog", () => {
    renderCard(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
        setup: { stage: "moving_settings", state: "awaiting_consent" },
      }),
      {},
    );

    const source = screen.getByTestId("host-settings-source");
    expect(source.textContent).toContain("Local");
    expect(screen.queryByRole("combobox", { name: "Environment" })).toBeNull();
    fireEvent.click(screen.getByTestId("host-environment-move-personal"));
    expect(useOnePlanMoveStore.getState().request).toMatchObject({
      hostId: "old",
      from: "local",
      to: { kind: "personal" },
    });
  });

  it("does not label a team-owned computer Local when its planes are local", () => {
    renderCard(
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Designers" },
        planes: { records: "local", broker: "local", room: "local" },
      }),
      {},
    );

    const source = screen.getByTestId("host-settings-source").textContent;
    expect(source).toContain("Personal");
    expect(source).not.toContain("Local");
    expect(screen.queryByTestId("host-environment-move-personal")).toBeNull();
  });

  it("keeps the setup line on a computer whose unresolved setup stopped", async () => {
    renderCardOnThisComputer(
      environmentStatusFixture({
        principal: null,
        planes: { records: "moved", broker: "moved", room: "moved" },
        setup: { stage: "applying", state: "stalled" },
      }),
      {},
    );

    const source = screen.getByTestId("host-settings-source");
    expect(source.textContent).toContain(
      "Setup stopped while applying your settings.",
    );
    expect(source.textContent).not.toContain("Runs Personal");
    expect(source.textContent).not.toContain("Runs its own settings");
    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "local",
        hostId: "old",
        hostName: "Old laptop",
      });
    });
  });

  it("shows the unfinished give line for needs_person even after the team leaves the directory", async () => {
    setEnvironmentDirectory(
      [GIVE_DIRECTORY_ROW],
      [[GIVE_ENVIRONMENT_ID, "admin"]],
    );
    const client = renderCardWithBinding(
      giveMoveStatus("needs_person", GIVE_ATTEMPT_ID),
      {},
      {
        binding: { ...PERSONAL_BINDING, hostId: GIVE_HOST_ID },
        retrySupported: true,
        owner: CURRENT_USER,
        isLocalMachine: true,
        hostId: GIVE_HOST_ID,
      },
    );

    const notice = () =>
      screen.getByTestId("host-settings-card-give-not-finished").textContent;
    await waitFor(() => {
      expect(notice()).toBe(
        "Giving this computer to Admin team was not finished.",
      );
    });

    directoryAnswer = { kind: "ok", list: { environments: [] } };
    await act(() =>
      client.refetchQueries({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "environment.list",
          ),
      }),
    );
    await waitFor(() => {
      expect(notice()).toBe("Giving this computer to a team was not finished.");
    });
  });

  it("keeps a successful empty team list free of the read error", () => {
    renderCardOnThisComputer(environmentStatusFixture({}), {});

    expect(screen.queryByText("Couldn't load teams.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("shows the Environment row label and keeps Details beside its value", () => {
    renderCard(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
        setup: { stage: "moving_settings", state: "awaiting_consent" },
      }),
      {},
    );

    expect(screen.getByText("Environment")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      "Local",
    );
  });

  it("shows N of M items applied while moving", () => {
    renderCard(
      environmentStatusFixture({
        // No consent while a move runs: the status serves the migration
        // MARKER's consent and the host writes that marker only once the upload
        // has finished (`traycer-host/.../migration/migrator.ts`, step 5). A
        // fixture that sets it here invites a reader to key on it.
        setup: { stage: "moving_settings", state: "running" },
        moveDestination: { kind: "personal" },
        items: [
          itemStatusFixture({ kind: "variable", key: "A", status: "applied" }),
          itemStatusFixture({ kind: "variable", key: "B", status: "applied" }),
          itemStatusFixture({ kind: "variable", key: "C", status: "pending" }),
        ],
        pendingUploads: [pendingUploadFixture({ kind: "variable", key: "D" })],
      }),
      {},
    );

    expect(
      screen
        .getByTestId("host-settings-card-progress")
        .textContent.replace(/\s+/g, " "),
    ).toBe(
      "Moving this computer's settings to Personal · 2 of 4 items applied",
    );
    const source = screen.getByRole("combobox", { name: "Environment" });
    expect(source.textContent).toBe("Personal");
    expect(source.hasAttribute("disabled")).toBe(true);
    const row = screen.getByTestId("host-settings-card-progress").parentElement;
    expect(row?.contains(screen.getByRole("button", { name: "Details" }))).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByTestId("overview-stop-sharing")).toBeTruthy();
  });

  it("holds the Move button during a give and offers Move to Personal again when it ends", () => {
    const statusController: CardStatusController = {
      update: () => undefined,
    };
    const giveStatus = giveMoveStatus("running", GIVE_ATTEMPT_ID);
    renderCardWithBinding(
      {
        ...giveStatus,
        planes: { records: "local", broker: "local", room: "local" },
      },
      {},
      {
        binding: PERSONAL_BINDING,
        retrySupported: true,
        owner: null,
        isLocalMachine: false,
        statusController,
      },
    );

    const heldMove = screen.getByTestId("host-environment-move-personal");
    expect(heldMove.hasAttribute("disabled")).toBe(true);

    statusController.update({
      ...giveStatus,
      move: null,
      planes: { records: "local", broker: "local", room: "local" },
    });

    expect(
      screen
        .getByTestId("host-environment-move-personal")
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("holds Move on Personal and names the team once its label loads", async () => {
    setEnvironmentDirectory(
      [GIVE_DIRECTORY_ROW],
      [[GIVE_ENVIRONMENT_ID, "admin"]],
    );
    const statusController: CardStatusController = {
      update: () => undefined,
    };
    const activeGiveStatus: EnvironmentStatusResponseV14 = {
      ...giveMoveStatus("running", GIVE_ATTEMPT_ID),
      principal: { kind: "personal" },
      planes: { records: "moved", broker: "moved", room: "moved" },
      consent: { acceptedAt: ACCEPTED_AT, planHash: GIVE_PLAN_HASH },
      setup: { stage: "done", state: "done" },
    };
    renderCardWithBinding(
      activeGiveStatus,
      {},
      {
        binding: PERSONAL_BINDING,
        retrySupported: true,
        owner: CURRENT_USER,
        isLocalMachine: false,
        statusController,
      },
    );

    expect(
      screen.getByTestId("host-environment-move-to").hasAttribute("disabled"),
    ).toBe(true);

    expect(screen.getByText("Giving this computer to a team")).toBeTruthy();
    expect(
      await screen.findByText("Giving this computer to Admin team"),
    ).toBeTruthy();

    statusController.update({ ...activeGiveStatus, move: null });

    expect(
      screen.getByTestId("host-environment-move-to").hasAttribute("disabled"),
    ).toBe(false);
  });

  it("shows no count while the move has registered no item", () => {
    renderCard(
      environmentStatusFixture({
        setup: { stage: "moving_settings", state: "running" },
        moveDestination: { kind: "personal" },
      }),
      {},
    );

    expect(
      screen
        .getByTestId("host-settings-card-progress")
        .textContent.replace(/\s+/g, " "),
    ).toBe("Moving this computer's settings to Personal");
  });

  it("keeps a move moving whose state is named like an inherited property", () => {
    const status = environmentStatusFixture({
      setup: { stage: "moving_settings", state: "constructor" },
      moveDestination: { kind: "personal" },
    });

    renderCard(status, {});

    expect(screen.getByTestId("host-settings-card-progress")).toBeTruthy();
    expect(screen.queryByTestId("host-settings-card-move-stopped")).toBeNull();
    expect(moveHasStopped(status)).toBe(false);
    expect(moveIsRunning(status)).toBe(true);
    expect(moveDiagnosticsExport(status, null, 0).stopReason).toBeNull();
  });

  describe("a committed one-plan move that still owes stage operations", () => {
    const owedStatus = (
      state: "running" | "stalled",
      rows: readonly string[],
    ) =>
      environmentStatusFixture({
        setup: { stage: "moving_settings", state },
        moveDestination: { kind: "personal" },
        items: [
          itemStatusFixture({ kind: "variable", key: "A", status: "applied" }),
          itemStatusFixture({ kind: "variable", key: "B", status: "applied" }),
          itemStatusFixture({ kind: "variable", key: "C", status: "applied" }),
        ],
        pendingUploads: rows.map((key) =>
          pendingUploadFixture({
            uploadId: `move:acceptance-1:stage_model_provider_key:${key}`,
            kind: "model_provider_key",
            key,
          }),
        ),
      });

    it("shows the moving line with the rows counted while a try runs", () => {
      renderCard(
        owedStatus("running", ["opencode:openai", "opencode:groq"]),
        {},
      );

      expect(
        screen
          .getByTestId("host-settings-card-progress")
          .textContent.replace(/\s+/g, " "),
      ).toBe(
        "Moving this computer's settings to Personal · 3 of 5 items applied",
      );
    });

    it.each([
      [["opencode:openai", "opencode:groq"], "2 items left"],
      [["opencode:groq"], "1 item left"],
    ])("shows how many rows are left once a try failed: %j", (rows, left) => {
      renderCard(owedStatus("stalled", rows), {});

      expect(
        screen.getByTestId("host-settings-card-move-stopped").textContent,
      ).toBe(`Moving stopped: it timed out. ${left}.`);
    });

    it("names the destination the computer's own status gives, and none when it gives none", () => {
      renderCard(
        {
          ...owedStatus("running", ["opencode:openai"]),
          moveDestination: { kind: "team", teamName: "Designers" },
        },
        {},
      );
      expect(
        screen.getByTestId("host-settings-card-progress").textContent,
      ).toBe(
        "Moving this computer's settings to Designers · 3 of 4 items applied",
      );
    });

    it("shows no destination sentence for a computer finishing owed steps on Local", () => {
      renderCard(
        {
          ...owedStatus("running", []),
          moveDestination: { kind: "local" },
          principal: null,
          planes: { records: "moved", broker: "moved", room: "moved" },
        },
        {},
      );
      expect(screen.queryByTestId("host-settings-card-progress")).toBeNull();
      expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
    });

    it("reads no destination from the principal or the planes when the status names none", () => {
      renderCard(
        {
          ...owedStatus("running", ["opencode:openai"]),
          moveDestination: null,
          principal: { kind: "personal" },
        },
        {},
      );
      expect(screen.queryByTestId("host-settings-card-progress")).toBeNull();
      expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
    });

    it("names Personal for a computer that is unbound until its follow lands", () => {
      renderCard(
        {
          ...owedStatus("running", []),
          moveDestination: { kind: "personal" },
          principal: null,
          planes: { records: "local", broker: "local", room: "local" },
        },
        {},
      );
      expect(
        screen.getByTestId("host-settings-card-progress").textContent,
      ).toContain("to Personal");
    });

    it("says where an unfinished setup stands when it cannot yet say what the computer runs", () => {
      renderCard(
        environmentStatusFixture({
          principal: null,
          planes: { records: "moved", broker: "moved", room: "moved" },
          setup: { stage: "applying", state: "stalled" },
        }),
        {},
      );

      expect(screen.getByTestId("host-settings-source").textContent).toContain(
        "Setup stopped while applying your settings.",
      );
    });

    it("shows no move line once the rows clear", () => {
      renderCard(environmentStatusFixture({}), {});

      expect(
        screen.queryByTestId("host-settings-card-move-stopped"),
      ).toBeNull();
      expect(screen.queryByTestId("host-settings-card-progress")).toBeNull();
    });
  });

  describe("when the move stopped", () => {
    const stoppedStatus = (state: "stalled" | "failed") =>
      environmentStatusFixture({
        setup: { stage: "moving_settings", state },
        items: [
          itemStatusFixture({ kind: "variable", key: "A", status: "applied" }),
          itemStatusFixture({ kind: "variable", key: "B", status: "pending" }),
          itemStatusFixture({ kind: "variable", key: "C", status: "pending" }),
        ],
        pendingUploads: [pendingUploadFixture({ kind: "variable", key: "D" })],
      });

    it("says it timed out when it stalled, with the items left", () => {
      renderCard(stoppedStatus("stalled"), {});

      expect(
        screen.getByTestId("host-settings-card-move-stopped").textContent,
      ).toBe("Moving stopped: it timed out. 3 items left.");
      const stopped = screen.getByRole("combobox", { name: "Environment" });
      expect(within(stopped).getByText("Old laptop")).toBeTruthy();
      expect(within(stopped).queryByText("Local")).toBeNull();
      expect(stopped.hasAttribute("disabled")).toBe(true);
      expect(screen.queryByTestId("host-settings-card-progress")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Details" }));
      expect(screen.getByTestId("overview-stop-sharing")).toBeTruthy();
    });

    it("says it couldn't finish when it failed", () => {
      renderCard(stoppedStatus("failed"), {});

      expect(
        screen.getByTestId("host-settings-card-move-stopped").textContent,
      ).toBe("Moving stopped: it couldn't finish. 3 items left.");
    });

    it("sends environment.setup.retry from Retry", async () => {
      const retries: unknown[] = [];
      renderCard(stoppedStatus("stalled"), {
        "environment.setup.retry": (request) => {
          retries.push(request);
          return { attemptId: "retry-1" };
        },
      });

      expect(
        screen
          .getByRole("button", { name: "Retry" })
          .getAttribute("data-variant"),
      ).toBe("ghost");
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      await waitFor(() => expect(retries).toEqual([{}]));
    });

    it("offers no Retry on a host without environment.setup.retry", () => {
      renderCardWithRetry(stoppedStatus("failed"), {}, false);

      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Export diagnostics" }),
      ).toBeTruthy();
    });

    it("opens the Details drawer on Export diagnostics", () => {
      renderCard(stoppedStatus("failed"), {});
      expect(screen.queryByTestId("details-dialog")).toBeNull();

      fireEvent.click(
        screen.getByRole("button", { name: "Export diagnostics" }),
      );

      expect(screen.getByTestId("details-dialog").dataset.tab).toBe("export");
      expect(saveMock.saveBlobToDisk).not.toHaveBeenCalled();
    });

    it("saves the move's own diagnostics file from Export diagnostics when the computer has no binding", async () => {
      detailsMock.subject = null;
      const attempt: SetupAttempt = {
        attemptId: "retry-1",
        scriptHash: "hash-of-the-script",
        itemRevision: 1,
        trigger: "retry",
        startedAt: 1_000,
        endedAt: 2_000,
        exitStatus: 1,
        stageReached: "applying",
        result: "failed",
      };
      renderCard(stoppedStatus("stalled"), {
        "environment.setup.attempts": () => ({ attempts: [attempt] }),
      });

      fireEvent.click(
        screen.getByRole("button", { name: "Export diagnostics" }),
      );
      await waitFor(() =>
        expect(saveMock.saveBlobToDisk).toHaveBeenCalledOnce(),
      );
      const call = saveMock.saveBlobToDisk.mock.calls.at(0);
      if (call === undefined) throw new Error("nothing was saved");

      expect(call[1]).toBe("traycer-move-diagnostics.json");
      const anyExportTime: unknown = expect.any(Number);
      expect(JSON.parse(await call[0].text())).toEqual({
        version: 1,
        exportedAt: anyExportTime,
        setup: { stage: "moving_settings", state: "stalled" },
        stopReason: "it timed out",
        items: { applied: 1, total: 4 },
        pendingUploads: 1,
        attempts: [
          {
            attemptId: "retry-1",
            trigger: "retry",
            itemRevision: 1,
            startedAt: 1_000,
            endedAt: 2_000,
            exitStatus: 1,
            stageReached: "applying",
            result: "failed",
          },
        ],
      });
      expect(screen.queryByTestId("details-dialog")).toBeNull();
    });
  });

  it("leaves a configuration's sandbox defaults out of the items moving", () => {
    expect(
      hostSettingsCardState(
        environmentStatusFixture({
          setup: { stage: "moving_settings", state: "running" },
          items: [
            itemStatusFixture({
              kind: "variable",
              key: "A",
              status: "applied",
            }),
            itemStatusFixture({
              kind: "sandbox_defaults",
              key: "sandbox",
              status: "pending",
            }),
          ],
        }),
      ),
    ).toEqual({ kind: "moving", applied: 1, total: 1 });
  });

  it("shows the accepted date in Details after setup is past the move", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(DATED_LINES_READ_AT);
    renderCard(
      environmentStatusFixture({
        // Set HERE and nowhere above: the marker that carries this consent is
        // written when the move finishes, so a status past the move is the
        // only one that really has one.
        consent: { acceptedAt: ACCEPTED_AT, planHash: "h" },
        setup: { stage: "done", state: "done" },
      }),
      {},
    );

    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      "Personal",
    );
    expect(screen.queryByText("Moved to Personal on 20 Oct")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByTestId("details-dialog").textContent).toContain(
      "Moved to Personal on 20 Oct",
    );
  });

  it("shows the local value while an upload is still pending", () => {
    renderCard(
      environmentStatusFixture({
        planes: { records: "moved", broker: "local", room: "moved" },
        pendingUploads: [pendingUploadFixture({ kind: "variable", key: "D" })],
        setup: null,
      }),
      {},
    );

    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      "Local",
    );
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByTestId("overview-stop-sharing")).toBeTruthy();
  });

  it("keeps Stop using Personal in Details for a legacy shared computer", () => {
    renderCard(
      environmentStatusFixture({
        planes: {
          records: "shared_unrecorded",
          broker: "shared_unrecorded",
          room: "shared_unrecorded",
        },
      }),
      {},
    );

    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      "Personal",
    );
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(
      screen.getByTestId("overview-shared-by-earlier-version").textContent,
    ).toContain("Shared by an earlier version");
    expect(screen.getByTestId("overview-stop-sharing").textContent).toBe(
      "Stop using Personal on this computer",
    );
    fireEvent.click(
      screen.getByTestId("overview-shared-by-earlier-version-details"),
    );
    expect(useRetrospectiveSheetStore.getState()).toMatchObject({
      target: { hostId: "old", hostName: "Old laptop" },
      open: true,
    });
  });

  it("shows the team's name as the Settings source, with no select to change it", () => {
    renderCardWithBinding(
      environmentStatusFixture({}),
      {},
      {
        binding: TEAM_BINDING,
        retrySupported: true,
        owner: null,
        isLocalMachine: false,
      },
    );

    expect(screen.queryByRole("combobox", { name: "Environment" })).toBeNull();
    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      "Designers",
    );
  });

  it("names the team on a team-owned computer", () => {
    renderCardWithBinding(
      environmentStatusFixture({}),
      {},
      {
        binding: TEAM_BINDING,
        retrySupported: true,
        owner: null,
        isLocalMachine: false,
      },
    );

    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      "Designers",
    );
  });

  it("opens the Stop sharing review from Details", async () => {
    renderCard(
      environmentStatusFixture({
        planes: {
          records: "shared_unrecorded",
          broker: "shared_unrecorded",
          room: "shared_unrecorded",
        },
      }),
      {
        "environment.move.stopPreview": () => ({
          managed: [],
          needsChoice: [],
        }),
      },
    );

    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    fireEvent.click(screen.getByTestId("overview-stop-sharing"));

    expect(
      await screen.findByTestId("stop-sharing-managed-empty"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("stop-sharing-confirm").hasAttribute("disabled"),
    ).toBe(false);
  });

  it("shows the host name and its detail after every plane stopped using Personal", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(DATED_LINES_READ_AT);
    renderCard(
      environmentStatusFixture({
        principal: null,
        planes: { records: "stopped", broker: "stopped", room: "stopped" },
        stoppedAt: STOPPED_AT,
      }),
      {},
    );

    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      "Local",
    );
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(
      screen.getByText("This computer stopped using Personal on 21 Oct"),
    ).toBeTruthy();
    expect(screen.queryByTestId("overview-stop-sharing")).toBeNull();
  });

  it("shows Personal for an unrecorded shared computer", () => {
    renderCard(environmentStatusFixture({ setup: null }), {});
    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      "Personal",
    );
  });
});

describe("<HostOverviewSettingsCard /> after Stop using Personal", () => {
  it("counts the removals a stop still owes, and names each failed one with its failure", () => {
    renderCard(
      environmentStatusFixture({
        principal: null,
        reachability: "offline",
        planes: { records: "stopped", broker: "stopped", room: "stopped" },
        stoppedAt: STOPPED_AT,
        items: [
          itemStatusFixture({ kind: "variable", key: "A", status: "pending" }),
          itemStatusFixture({ kind: "variable", key: "B", status: "pending" }),
          itemStatusFixture({
            kind: "variable",
            key: "LOG_LEVEL",
            status: "failed",
            code: "permission_denied",
          }),
        ],
      }),
      {},
    );
    fireEvent.click(screen.getByRole("button", { name: "Details" }));

    expect(
      screen.getByTestId("overview-stop-cleanup-pending").textContent,
    ).toBe("2 items still being removed from this computer.");
    expect(
      screen
        .getAllByTestId("overview-stop-cleanup-failed")
        .map((line) => line.textContent),
    ).toEqual(["LOG_LEVEL couldn't be removed: permission denied."]);
  });

  it("explains Stop using Personal under its button", () => {
    renderCard(environmentStatusFixture({}), {});
    fireEvent.click(screen.getByRole("button", { name: "Details" }));

    expect(screen.getByTestId("overview-stop-sharing").textContent).toBe(
      "Stop using Personal on this computer",
    );
    expect(screen.getByTestId("overview-stop-sharing-help").textContent).toBe(
      "Returns Old laptop to its own settings: it stops receiving Personal and reporting to it. Shows what Personal manages here first. Nothing in Personal is deleted.",
    );
  });

  it("refetches a changed preview on choices_missing, names the row that now needs a choice, and sends again only once it has one", async () => {
    const logLevel = {
      row: {
        kind: "variable",
        key: "LOG_LEVEL",
        os: "any" as const,
        label: "LOG_LEVEL",
        detail: null,
      },
      reason: "edited_here" as const,
      origin: "changed_here" as const,
      usedBy: [],
    };
    const editor = {
      row: {
        kind: "variable",
        key: "EDITOR",
        os: "any" as const,
        label: "EDITOR",
        detail: null,
      },
      reason: "depended_on" as const,
      origin: "depended_on" as const,
      usedBy: [],
    };
    const previews: EnvironmentMoveStopPreviewResponseV11[] = [
      { managed: [], needsChoice: [logLevel] },
      { managed: [], needsChoice: [logLevel, editor] },
    ];
    let previewReads = 0;
    const sent: EnvironmentMoveStopRequestV12[] = [];
    renderCard(environmentStatusFixture({}), {
      "environment.status": () => environmentStatusFixture({}),
      "environment.move.stopPreview": () => {
        const preview = previews[Math.min(previewReads, previews.length - 1)];
        previewReads += 1;
        return preview;
      },
      "environment.move.stop": (request) => {
        sent.push(request);
        return sent.length === 1
          ? { outcome: "choices_missing" }
          : { outcome: "stopped" };
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    fireEvent.click(screen.getByTestId("overview-stop-sharing"));
    fireEvent.click(
      await screen.findByTestId(
        "stop-sharing-choice-variable-LOG_LEVEL-keep_locally",
      ),
    );
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));

    const changed = await screen.findByTestId("stop-sharing-preview-changed");
    expect(changed.textContent).toContain("EDITOR");
    const confirm = screen.getByTestId("stop-sharing-confirm");
    expect(confirm instanceof HTMLButtonElement && confirm.disabled).toBe(true);

    fireEvent.click(
      screen.getByTestId(
        "stop-sharing-choice-variable-EDITOR-remove_from_this_computer",
      ),
    );
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({
      profileMode: null,
      profileSignIns: [],
      choices: [
        { kind: "variable", key: "LOG_LEVEL", choice: "keep_locally" },
        {
          kind: "variable",
          key: "EDITOR",
          choice: "remove_from_this_computer",
        },
      ],
    });
  });
});

describe("hostSettingsCardState", () => {
  it("reads moved off status.consent when setup has not started or has left the move", () => {
    const consent = { acceptedAt: ACCEPTED_AT, planHash: "h" };
    expect(
      hostSettingsCardState(environmentStatusFixture({ consent, setup: null })),
    ).toEqual({ kind: "moved", acceptedAt: ACCEPTED_AT });
    expect(hostSettingsCardState(environmentStatusFixture({}))).toEqual({
      kind: "other",
    });
  });
});

describe("hostSettingsRowModel", () => {
  it.each([
    [
      "local",
      { planes: { records: "local", broker: "local", room: "local" } },
      "local",
    ],
    [
      "partly moved",
      { planes: { records: "local", broker: "moved", room: "moved" } },
      "local",
    ],
    [
      "stopped on every plane",
      { planes: { records: "stopped", broker: "stopped", room: "stopped" } },
      "local",
    ],
    [
      "moving",
      { setup: { stage: "moving_settings", state: "running" } },
      "progress",
    ],
    [
      "move stopped",
      { setup: { stage: "moving_settings", state: "failed" } },
      "progress",
    ],
    [
      "moved",
      {
        consent: { acceptedAt: ACCEPTED_AT, planHash: "h" },
        setup: { stage: "done", state: "done" },
      },
      "personal",
    ],
    [
      "legacy shared",
      {
        planes: {
          records: "shared_unrecorded",
          broker: "shared_unrecorded",
          room: "shared_unrecorded",
        },
      },
      "personal",
    ],
  ] as const)("places %s settings", (_name, overrides, expected) => {
    const model = hostSettingsRowModel(
      environmentStatusFixture(overrides),
      PERSONAL_BINDING,
      "Old laptop",
    );
    if (expected === "progress") {
      expect(model.kind).toBe("progress");
      return;
    }
    expect(model.kind).toBe("select");
    if (model.kind !== "select") return;
    expect(model.value).toBe(expected);
    expect(model.options.map((option) => option.label)).not.toContain(
      "Designers",
    );
    expect(model.options.map((option) => option.label)).toContain("Personal");
    expect(model.options.map((option) => option.label)).toContain("Old laptop");
  });

  it("names Personal and this host, and hides the detail sentences in the closed trigger", () => {
    const model = hostSettingsRowModel(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
      }),
      PERSONAL_BINDING,
      "Old laptop",
    );
    expect(model).toMatchObject({
      kind: "select",
      value: "local",
      description: "Runs its own settings, not in Personal yet",
      options: [
        {
          value: "personal",
          label: "Personal",
          detail: "Runs Personal",
        },
        {
          value: "local",
          label: "Old laptop",
          detail: "its own settings, not in Personal yet",
        },
      ],
    });
  });

  it("shows Personal rather than a Local selection for a team-owned computer with local planes", () => {
    expect(
      hostSettingsRowModel(
        environmentStatusFixture({
          principal: { kind: "team", teamName: "Designers" },
          planes: { records: "local", broker: "local", room: "local" },
        }),
        PERSONAL_BINDING,
        "Old laptop",
      ),
    ).toMatchObject({ kind: "select", value: "personal" });
  });

  it("uses the team's name as a fixed value", () => {
    expect(
      hostSettingsRowModel(
        environmentStatusFixture({}),
        TEAM_BINDING,
        "Old laptop",
      ),
    ).toEqual({
      kind: "team",
      environmentId: "team",
      label: "Designers",
      description: "Runs Designers",
    });
  });

  it("does not treat an implicit binding as team-owned, including a null principal", () => {
    const status = environmentStatusFixture({
      principal: null,
      planes: {
        records: "shared_unrecorded",
        broker: "shared_unrecorded",
        room: "shared_unrecorded",
      },
    });
    expect(
      hostSettingsRowModel(status, PERSONAL_BINDING, "Old laptop"),
    ).toMatchObject({
      kind: "select",
      value: "personal",
    });
  });

  it("keeps unresolved setup on this computer with its status as the detail", () => {
    expect(
      hostSettingsRowModel(
        environmentStatusFixture({
          principal: null,
          planes: { records: "moved", broker: "moved", room: "moved" },
          setup: { stage: "applying", state: "stalled" },
        }),
        PERSONAL_BINDING,
        "Old laptop",
      ),
    ).toEqual({
      kind: "select",
      value: "local",
      description: "Setup stopped while applying your settings.",
      options: [
        {
          value: "local",
          label: "Old laptop",
          detail: "Setup stopped while applying your settings.",
          action: "none",
        },
      ],
    });
  });

  it("reserves the row while status or binding is unread", () => {
    expect(
      hostSettingsRowModel(null, PERSONAL_BINDING, "Old laptop").kind,
    ).toBe("loading");
    expect(
      hostSettingsRowModel(environmentStatusFixture({}), null, "Old laptop")
        .kind,
    ).toBe("loading");
  });
});

describe("<HostOverviewSettingsCard /> follows the rail", () => {
  const localPick = {
    kind: "local" as const,
    hostId: "old",
    hostName: "Old laptop",
  };

  it("writes Personal, the host, the team, and a move, and leaves a stopped move that has no Local row", async () => {
    // Personal is written over another computer's Local pick; this host's own
    // turns into Personal by the pick upkeep instead.
    const spareLocalPick = {
      kind: "local",
      hostId: "spare",
      hostName: "Spare desktop",
    } as const;
    useSettingsEnvironmentPickStore.setState({ pick: spareLocalPick });
    renderCard(
      environmentStatusFixture({
        planes: {
          records: "shared_unrecorded",
          broker: "shared_unrecorded",
          room: "shared_unrecorded",
        },
      }),
      {},
    );
    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
    });
    cleanup();

    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: PERSONAL_PICK,
    });
    renderCard(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
      }),
      {},
    );
    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        localPick,
      );
    });
    cleanup();

    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: PERSONAL_PICK,
    });
    renderCardWithBinding(
      environmentStatusFixture({}),
      {},
      {
        binding: TEAM_BINDING,
        retrySupported: true,
        owner: null,
        isLocalMachine: false,
      },
    );
    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: TEAM_BINDING.environment.environmentId,
      });
    });
    cleanup();

    useSettingsEnvironmentPickStore.setState({ pick: spareLocalPick });
    renderCard(
      environmentStatusFixture({
        setup: { stage: "moving_settings", state: "running" },
      }),
      {},
    );
    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
    });
    cleanup();

    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: PERSONAL_PICK,
    });
    renderCard(
      environmentStatusFixture({
        setup: { stage: "moving_settings", state: "failed" },
      }),
      {},
    );
    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    });
  });

  it("keeps Personal on the rail when viewing a Still local row inside Personal › Hosts", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: PERSONAL_PICK,
      defaultPick: PERSONAL_PICK,
    });
    const actsBefore = useSettingsEnvironmentPickStore.getState().acts;
    renderCardWithBinding(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
      }),
      {},
      {
        binding: PERSONAL_BINDING,
        retrySupported: true,
        owner: null,
        isLocalMachine: true,
        pageContext: {
          environmentId: null,
          isLocalSettingsHost: true,
          environmentName: "Personal",
          isTeamEnvironment: false,
          isStillLocal: true,
          isStillLocalViewedFromPersonal: true,
          onOpenStillLocalSettings: () => undefined,
          duplicateShortId: null,
          duplicateNameCount: 0,
          versionFacts: null,
          overrides: null,
        },
      },
    );
    await screen.findByTestId("host-settings-source");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(useSettingsEnvironmentPickStore.getState().acts).toBe(actsBefore);
  });
});

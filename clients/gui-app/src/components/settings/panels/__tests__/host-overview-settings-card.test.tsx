import {
  QueryClient,
  QueryClientProvider,
  hashKey,
} from "@tanstack/react-query";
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
  EnvironmentStatusResponseV13,
  SetupAttempt,
} from "@traycer/protocol/host/environment-schemas";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import type {
  EnvironmentHostBinding,
  EnvironmentPreviewLocalFactsRequest,
} from "@traycer/protocol/host/environment/contracts";
import { environmentPreviewLocalFactsRequestSchema } from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentMoveStopPreviewResponseV11,
  EnvironmentMoveStopRequestV12,
} from "@traycer/protocol/host/environment/move-contracts";
import type {
  EnvironmentMoveStageRequest,
  EnvironmentMoveStartRequest,
  EnvironmentMovePlanRequestV20,
} from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  fakeEnvironmentCloud,
  type FakeEnvironmentCloud,
} from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  SandboxOwnershipFetchResult,
  SandboxOwnershipStep,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { TEAM_TRANSFER_SANDBOX_DISCLOSURE } from "@traycer/protocol/host/environment/team-transfer-disclosure";
import type { EnvironmentDescriptor } from "@traycer/protocol/host/environment/contracts";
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
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useHandedGivesStore } from "@/stores/settings/handed-gives-store";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import { useRetrospectiveSheetStore } from "@/stores/settings/retrospective-sheet-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import {
  GIVE_ACCEPTANCE_ID,
  GIVE_ATTEMPT_ID,
  GIVE_DISCLOSURE_HASH,
  GIVE_PLAN,
  GIVE_PLAN_HASH,
  GIVE_TEAM_ID,
  giveMoveStatus as sharedGiveMoveStatus,
  giveStageFixture,
} from "@/components/settings/panels/__tests__/team-give-test-support";

// The owner change settles by asking the shell to refresh the fleet.
vi.mock("@/providers/use-runner-host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/providers/use-runner-host")>()),
  useRunnerHost: () => ({ refreshHostFleet: () => Promise.resolve() }),
}));

const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: { error: toasts.error },
}));

const hostBindingMock = vi.hoisted(
  (): {
    current: {
      readonly auth: unknown;
      readonly directory: { refresh: () => Promise<void> };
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

// A write's press reads its sign-in through the runtime's own hook.
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => hostBindingMock.current,
}));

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
let directoryReadCount: number;
let roleAnswers: Map<string, string | null>;
let ownershipSteps: SandboxOwnershipStep[];
let ownershipAnswer: (
  step: SandboxOwnershipStep,
) => Promise<SandboxOwnershipFetchResult>;

const ACCEPTED_AT = Date.UTC(2026, 9, 20, 12);
const STOPPED_AT = Date.UTC(2026, 9, 21, 12);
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
): EnvironmentStatusResponseV13 {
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
const GIVE_STAGE = giveStageFixture({
  hostId: GIVE_HOST_ID,
  environmentId: GIVE_ENVIRONMENT_ID,
  teamId: GIVE_TEAM_ID,
});

interface GiveCalls {
  readonly plans: EnvironmentMovePlanRequestV20[];
  readonly stages: EnvironmentMoveStageRequest[];
  readonly starts: EnvironmentMoveStartRequest[];
  readonly localFacts: EnvironmentPreviewLocalFactsRequest[];
}

function giveHandlers(
  calls: GiveCalls,
  readStatus: () =>
    | EnvironmentStatusResponseV13
    | Promise<EnvironmentStatusResponseV13>,
  activeTurns: number | null,
): MockHandlerMap<HostRpcRegistry> {
  return {
    "environment.move.plan": (request) => {
      calls.plans.push(request);
      return GIVE_PLAN;
    },
    "environment.move.stage": (request) => {
      calls.stages.push(request);
      return GIVE_STAGE;
    },
    "environment.move.start": (request) => {
      calls.starts.push(request);
      return {
        state: "running",
        attemptId: GIVE_ATTEMPT_ID,
        acceptanceId: GIVE_ACCEPTANCE_ID,
      };
    },
    "environment.status": () => readStatus(),
    "environment.previewLocalFacts": (request) => {
      calls.localFacts.push(
        environmentPreviewLocalFactsRequestSchema.parse(request),
      );
      return { activeTurns, terminals: null };
    },
  };
}

function giveCalls(): GiveCalls {
  return { plans: [], stages: [], starts: [], localFacts: [] };
}

async function openAdminGiveDialog(
  handlers: MockHandlerMap<HostRpcRegistry>,
  previewLocalFactsSupported: boolean,
) {
  setEnvironmentDirectory(
    [GIVE_DIRECTORY_ROW],
    [[GIVE_ENVIRONMENT_ID, "admin"]],
  );
  const queryClient = renderCardWithBinding(
    environmentStatusFixture({}),
    handlers,
    {
      binding: { ...PERSONAL_BINDING, hostId: GIVE_HOST_ID },
      retrySupported: true,
      owner: CURRENT_USER,
      isLocalMachine: true,
      hostId: GIVE_HOST_ID,
      previewLocalFactsSupported,
    },
  );
  const trigger = screen.getByRole("combobox", { name: "Environment" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /Admin team/ }));
  await screen.findByRole("dialog");
  await waitFor(() => {
    const confirm = screen.getByRole("button", {
      name: "Confirm at this computer",
    });
    expect(confirm.hasAttribute("disabled")).toBe(false);
  });
  return queryClient;
}

async function expectGiveChatCount(
  activeTurns: number | null,
  expectedLine: string | null,
): Promise<void> {
  const calls = giveCalls();
  const queryClient = await openAdminGiveDialog(
    giveHandlers(
      calls,
      () => giveMoveStatus("running", GIVE_ATTEMPT_ID),
      activeTurns,
    ),
    true,
  );
  await waitFor(() => expect(calls.localFacts).toHaveLength(1));
  expect(calls.localFacts).toEqual([
    { environmentId: "personal", subject: { kind: "computer" } },
  ]);

  if (expectedLine === null) {
    const queryKey = hostQueryKeys.method(
      GIVE_HOST_ID,
      "environment.previewLocalFacts",
      { environmentId: "personal", subject: { kind: "computer" } },
    );
    await waitFor(() =>
      expect(queryClient.getQueryState(queryKey)?.status).toBe("success"),
    );
    expect(
      screen.queryByText(/chat[s]? (is|are) running and will stop\./),
    ).toBeNull();
    expect(screen.queryByText("Running agents will stop.")).toBeNull();
    return;
  }

  expect(await screen.findByText(expectedLine)).toBeTruthy();
}

interface CardRenderOptions {
  readonly binding: EnvironmentHostBinding;
  readonly retrySupported: boolean;
  readonly owner: HostOwnerPrincipal | null;
  readonly isLocalMachine: boolean;
  readonly hostId?: string;
  readonly previewLocalFactsSupported?: boolean;
  readonly sandbox?: HostScopeSandbox;
  readonly statusController?: CardStatusController;
}

interface CardStatusController {
  update: (status: EnvironmentStatusResponseV13) => void;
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
  status: EnvironmentStatusResponseV13,
  handlers: MockHandlerMap<HostRpcRegistry>,
): QueryClient {
  return renderCardWithRetry(status, handlers, true);
}

function renderCardWithRetry(
  status: EnvironmentStatusResponseV13,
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
  status: EnvironmentStatusResponseV13,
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
  const cardTree = (cardStatus: EnvironmentStatusResponseV13) => (
    <QueryClientProvider client={queryClient}>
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
            sandbox={options.sandbox ?? null}
            isLocalMachine={options.isLocalMachine}
            receipt={receipt}
            railFollowRef={railFollowRef}
          />
        )}
      </WithReceipt>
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
  status: EnvironmentStatusResponseV13,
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
  toasts.error.mockReset();
  useHandedGivesStore.setState({ gives: [] });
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
  directoryReadCount = 0;
  roleAnswers = new Map();
  ownershipSteps = [];
  ownershipAnswer = () => Promise.reject(new Error("No owner change expected"));
  authnFixture = fakeEnvironmentCloud((request) => {
    const path = new URL(request.url).pathname;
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
      chosenSignIn: () => ({
        identityGeneration: 0,
        accountGeneration: 0,
        sessionFamily: null,
        userId: useAuthStore.getState().contextMetadata?.userId ?? null,
      }),
      signInCurrent: (chosen: { readonly userId: string | null }) =>
        chosen.userId ===
        (useAuthStore.getState().contextMetadata?.userId ?? null),
      readHostOwnership: (hostId: string) => giveOwnerRead(hostId),
      runSandboxOwnership: (step: SandboxOwnershipStep) => {
        ownershipSteps.push(step);
        return ownershipAnswer(step);
      },
      environmentCloud: () => authnFixture.cloud,
      listEnvironments: () => {
        directoryReadCount += 1;
        return Promise.resolve(directoryQueue.shift() ?? directoryAnswer);
      },
    },
    directory: {
      refresh: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    },
  };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "user" },
    shareableTeams: [],
  });
  useMoveSheetStore.setState({ target: null });
  useRetrospectiveSheetStore.setState({ target: null, open: false });
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  hostBindingMock.current = null;
  useAuthStore.getState().setSignedOut();
});

describe("<HostOverviewSettingsCard />", () => {
  it("shows the host name and its detail while awaiting, and selecting Personal opens the move sheet", async () => {
    renderCard(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
        setup: { stage: "moving_settings", state: "awaiting_consent" },
      }),
      {},
    );

    const trigger = screen.getByRole("combobox", { name: "Environment" });
    expect(within(trigger).getByText("Old laptop")).toBeTruthy();
    expect(within(trigger).queryByText("Local")).toBeNull();
    expect(
      within(trigger).getByText("its own settings, not in Personal yet")
        .className,
    ).toContain("in-data-[slot=select-trigger]:hidden");
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /^Personal/ }));
    expect(useMoveSheetStore.getState().target).toEqual({
      hostId: "old",
      hostName: "Old laptop",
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

    const trigger = screen.getByRole("combobox", { name: "Environment" });
    expect(trigger.textContent).toContain("Personal");
    expect(within(trigger).queryByText("Local")).toBeNull();
    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      "Runs Personal",
    );
  });

  it("offers team use from a computer whose unresolved setup stopped", async () => {
    setEnvironmentDirectory(
      [
        {
          environmentId: "team-a",
          ownerKind: "organization",
          ownerId: "org-a",
          roomId: "room-team",
          label: "Designers",
        },
      ],
      [["team-a", "admin"]],
    );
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

    const trigger = screen.getByRole("combobox", { name: "Environment" });
    expect(within(trigger).getByText("Old laptop")).toBeTruthy();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const teamOption = await screen.findByRole("option", {
      name: /Designers/,
    });
    expect(teamOption.textContent).toContain("Use this computer for the team");
    fireEvent.click(teamOption);

    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Use Old laptop for Designers?")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    ).toBeTruthy();
  });

  it("offers only teams whose authn role is Admin or Editor", async () => {
    const teams = [
      ["team-admin", "Admin team", "owner-admin", "admin"],
      ["team-editor", "Editor team", "owner-editor", "editor"],
      ["team-viewer", "Viewer team", "owner-viewer", "viewer"],
      ["team-unknown", "Unknown team", "owner-unknown", "billing"],
    ] as const;
    setEnvironmentDirectory(
      teams.map(([environmentId, label, ownerId]) => ({
        environmentId,
        ownerKind: "organization",
        ownerId,
        roomId: `room-${environmentId}`,
        label,
      })),
      teams.map(([environmentId, , , role]) => [environmentId, role] as const),
    );
    renderCardOnThisComputer(environmentStatusFixture({}), {});

    const trigger = screen.getByRole("combobox", { name: "Environment" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(
      await screen.findByRole("option", { name: /Admin team/ }),
    ).toBeTruthy();
    expect(screen.getByRole("option", { name: /Editor team/ })).toBeTruthy();
    await waitFor(() => {
      expect(
        authnFixture.requests.filter((request) =>
          request.url.endsWith("/members"),
        ),
      ).toHaveLength(4);
    });
    expect(screen.queryByRole("option", { name: /Viewer team/ })).toBeNull();
    expect(screen.queryByRole("option", { name: /Unknown team/ })).toBeNull();
  });

  it("shows the number of chats that will stop when giving a computer to a team", async () => {
    await expectGiveChatCount(3, "3 agents are running and will stop.");
  });

  it("uses the singular chat line when exactly one chat is running", async () => {
    await expectGiveChatCount(1, "1 agent is running and will stop.");
  });

  it("shows no running-chat line when no chat is running", async () => {
    await expectGiveChatCount(0, null);
  });

  it("keeps the running-chat count unknown when the host answers null", async () => {
    await expectGiveChatCount(null, "Running agents will stop.");
  });

  it("keeps the running-chat count unknown when the computer does not serve the method", async () => {
    const calls = giveCalls();
    const handlers: MockHandlerMap<HostRpcRegistry> = {
      ...giveHandlers(
        calls,
        () => giveMoveStatus("running", GIVE_ATTEMPT_ID),
        null,
      ),
      "environment.previewLocalFacts": (request) => {
        calls.localFacts.push(
          environmentPreviewLocalFactsRequestSchema.parse(request),
        );
        throw new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          message: "unknown method",
          requestId: "local-facts-unsupported",
          method: "environment.previewLocalFacts",
          fatalDetails: null,
        });
      },
    };
    await openAdminGiveDialog(handlers, true);

    expect(await screen.findByText("Running agents will stop.")).toBeTruthy();
    expect(calls.localFacts).toEqual([
      { environmentId: "personal", subject: { kind: "computer" } },
    ]);
  });

  it("gives a computer through the team plan, acceptance and status read", async () => {
    const calls = giveCalls();
    const doneStatus = Promise.withResolvers<EnvironmentStatusResponseV13>();
    let statusReads = 0;
    const queryClient = await openAdminGiveDialog(
      giveHandlers(
        calls,
        () => {
          statusReads += 1;
          return statusReads === 1
            ? giveMoveStatus("running", GIVE_ATTEMPT_ID)
            : doneStatus.promise;
        },
        0,
      ),
      true,
    );
    const ownershipKey = authQueryKeys.hostOwnershipAll();
    queryClient.setQueryData(ownershipKey, { hosts: [] });

    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );

    const progress = await screen.findByTestId(
      "team-computer-transfer-progress",
    );
    expect(progress).toBeTruthy();
    expect(
      screen.queryByText(
        "Old laptop now belongs to Admin team. Any Admin or Editor of the team can claim it as their own.",
      ),
    ).toBeNull();
    doneStatus.resolve(giveMoveStatus("done", GIVE_ATTEMPT_ID));
    expect(
      await screen.findByText(
        "Old laptop now belongs to Admin team. Any Admin or Editor of the team can claim it as their own.",
      ),
    ).toBeTruthy();
    const target = {
      kind: "team",
      environmentId: GIVE_ENVIRONMENT_ID,
      teamId: GIVE_TEAM_ID,
    } as const;
    expect(calls.plans[0]).toEqual({ target, personal: null });
    expect(calls.stages).toEqual([
      { target, keyChoices: [], personal: null, savesExecutables: false },
    ]);
    const [reads, writes] = [
      authnFixture.requests.filter(({ method }) => method === "GET"),
      authnFixture.requests.filter(({ method }) => method !== "GET"),
    ];
    expect(reads.map(({ url }) => new URL(url).pathname).sort()).toEqual([
      `/api/v3/environments/${GIVE_ENVIRONMENT_ID}/hosts`,
      `/api/v3/environments/${GIVE_ENVIRONMENT_ID}/hosts`,
      `/api/v3/environments/${GIVE_ENVIRONMENT_ID}/members`,
      `/api/v3/environments/${GIVE_ENVIRONMENT_ID}/members`,
    ]);
    expect(writes.map(({ method, url, body }) => [method, url, body])).toEqual([
      [
        "POST",
        `https://authn.test/api/v3/hosts/${GIVE_HOST_ID}/move-acceptances`,
        { ...GIVE_STAGE.evidence, disclosureHash: GIVE_DISCLOSURE_HASH },
      ],
    ]);
    expect(calls.starts).toEqual([
      {
        attemptId: GIVE_ATTEMPT_ID,
        planHash: GIVE_PLAN_HASH,
        acceptanceId: GIVE_ACCEPTANCE_ID,
      },
    ]);
    expect(queryClient.getQueryState(ownershipKey)?.isInvalidated).toBe(true);
    expect(hostBindingMock.current?.directory.refresh).toHaveBeenCalledOnce();
  });

  it("shows the unfinished give line for needs_person", async () => {
    const calls = giveCalls();
    await openAdminGiveDialog(
      giveHandlers(
        calls,
        () => giveMoveStatus("needs_person", GIVE_ATTEMPT_ID),
        0,
      ),
      true,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );

    expect(
      (await screen.findByTestId("team-give-not-finished")).textContent,
    ).toBe("Giving this computer to Admin team was not finished.");
  });

  it.each(["other owner", "failed read"] as const)(
    "decides a status with no attempt after the start using the %s",
    async (answer) => {
      const owner = Promise.withResolvers<HostOwnershipResult>();
      const readStarted = Promise.withResolvers<void>();
      giveOwnerRead = () => {
        readStarted.resolve();
        return owner.promise;
      };
      const calls = giveCalls();
      const queryClient = await openAdminGiveDialog(
        giveHandlers(calls, () => environmentStatusFixture({ move: null }), 0),
        true,
      );
      const statusHash = hashKey(
        hostQueryKeys.method(GIVE_HOST_ID, "environment.status", {}),
      );
      const answeredAfterStart = new Promise<void>((resolve) => {
        const stop = queryClient.getQueryCache().subscribe((event) => {
          if (
            event.type === "updated" &&
            event.action.type === "success" &&
            event.query.queryHash === statusHash &&
            calls.starts.length > 0
          ) {
            stop();
            resolve();
          }
        });
      });
      vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 10, 1));
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      await act(() => answeredAfterStart);
      await readStarted.promise;
      await act(async () => {
        if (answer === "other owner") {
          owner.resolve({
            kind: "ok",
            host: {
              hostId: GIVE_HOST_ID,
              owner: CURRENT_USER,
              kind: "personal",
              sharingGeneration: null,
              environmentId: null,
            },
          });
        } else {
          owner.reject(new Error("unavailable"));
        }
        await owner.promise.catch(() => undefined);
      });
      if (answer === "other owner") {
        expect(
          (await screen.findByTestId("team-give-not-finished")).textContent,
        ).toBe("Giving this computer to Admin team was not finished.");
      } else {
        expect(screen.queryByTestId("team-give-not-finished")).toBeNull();
      }
    },
  );

  it("ignores a cached status naming an older attempt until a fresh status arrives", async () => {
    const calls = giveCalls();
    const freshStatus = Promise.withResolvers<EnvironmentStatusResponseV13>();
    const queryClient = await openAdminGiveDialog(
      giveHandlers(calls, () => freshStatus.promise, 0),
      true,
    );
    const statusKey = hostQueryKeys.method(
      GIVE_HOST_ID,
      "environment.status",
      {},
    );
    queryClient.setQueryData(
      statusKey,
      giveMoveStatus("done", "older-attempt"),
      { updatedAt: 1 },
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );

    expect(screen.queryByTestId("team-give-not-finished")).toBeNull();
    expect(screen.getByTestId("team-computer-transfer-progress")).toBeTruthy();
    freshStatus.resolve(giveMoveStatus("running", GIVE_ATTEMPT_ID));
    await waitFor(() => {
      expect(queryClient.getQueryData(statusKey)).toEqual(
        giveMoveStatus("running", GIVE_ATTEMPT_ID),
      );
      expect(
        screen.getByTestId("team-computer-transfer-progress"),
      ).toBeTruthy();
      expect(screen.queryByTestId("team-give-not-finished")).toBeNull();
    });
  });

  it("stays silent when sign-in changes while the give acceptance is pending", async () => {
    const calls = giveCalls();
    const acceptanceRequested = Promise.withResolvers<void>();
    const acceptanceAnswer = Promise.withResolvers<{
      status: number;
      body: unknown;
    }>();
    const cloud = fakeEnvironmentCloud((request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/hosts"))
        return { status: 200, body: { hosts: [{ purgePending: false }] } };
      if (path.endsWith("/members"))
        return {
          status: 200,
          body: { viewer: { effectiveRole: "admin" } },
        };
      if (request.url.endsWith("/move-acceptances")) {
        acceptanceRequested.resolve();
        return acceptanceAnswer.promise;
      }
      throw new Error(
        `Unexpected cloud request: ${request.method} ${request.url}`,
      );
    });
    authnFixture = cloud;
    await openAdminGiveDialog(
      giveHandlers(calls, () => giveMoveStatus("done", GIVE_ATTEMPT_ID), 0),
      true,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    await acceptanceRequested.promise;
    cloud.origin.current = false;
    acceptanceAnswer.resolve({
      status: 201,
      body: { acceptanceId: GIVE_ACCEPTANCE_ID },
    });

    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Confirm at this computer" })
          .hasAttribute("disabled"),
      ).toBe(false);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByTestId("team-give-not-finished")).toBeNull();
      expect(screen.queryByText(/now belongs to Admin team/)).toBeNull();
      expect(calls.starts).toEqual([]);
    });
  });

  it("offers Retry when the team list read fails", async () => {
    directoryQueue = [{ kind: "unavailable" }];
    renderCardOnThisComputer(environmentStatusFixture({}), {});

    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("Couldn't load teams.");
    const trigger = screen.getByRole("combobox", { name: "Environment" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(
      screen.queryByRole("option", { name: /Use this computer for the team/ }),
    ).toBeNull();
    // An open select hides the rest of the page from the accessibility tree.
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    fireEvent.click(within(status).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(directoryReadCount).toBe(2));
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
      "Runs its own settings, not in Personal yet",
    );
    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      "Old laptop",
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

  it("holds the Environment source during a give and offers Personal again when it ends", async () => {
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

    const heldSource = screen.getByRole("combobox", { name: "Environment" });
    expect(heldSource.hasAttribute("disabled")).toBe(true);
    expect(heldSource.textContent).toBe("Old laptop");
    fireEvent.keyDown(heldSource, { key: "ArrowDown" });
    expect(screen.queryByRole("option", { name: /^Personal/ })).toBeNull();

    statusController.update({
      ...giveStatus,
      move: null,
      planes: { records: "local", broker: "local", room: "local" },
    });

    const source = screen.getByRole("combobox", { name: "Environment" });
    expect(source.hasAttribute("disabled")).toBe(false);
    fireEvent.keyDown(source, { key: "ArrowDown" });
    expect(
      await screen.findByRole("option", { name: /^Personal/ }),
    ).toBeTruthy();
  });

  it("holds the select during a give on Personal", async () => {
    setEnvironmentDirectory(
      [GIVE_DIRECTORY_ROW],
      [[GIVE_ENVIRONMENT_ID, "admin"]],
    );
    const statusController: CardStatusController = {
      update: () => undefined,
    };
    const activeGiveStatus: EnvironmentStatusResponseV13 = {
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

    const heldSource = screen.getByRole("combobox", {
      name: "Environment",
    });
    expect(heldSource.hasAttribute("disabled")).toBe(true);
    expect(heldSource.textContent).toBe("Personal");
    fireEvent.keyDown(heldSource, { key: "ArrowDown" });
    expect(screen.queryByRole("option", { name: /Admin team/ })).toBeNull();
    expect(screen.queryByRole("option", { name: /Old laptop/ })).toBeNull();

    statusController.update({ ...activeGiveStatus, move: null });

    const source = screen.getByRole("combobox", { name: "Environment" });
    expect(source.hasAttribute("disabled")).toBe(false);
    fireEvent.keyDown(source, { key: "ArrowDown" });
    expect(
      await screen.findByRole("option", { name: /Admin team/ }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("option", { name: /Old laptop/ }),
    ).toBeTruthy();
  });

  it("shows no count while the move has registered no item", () => {
    renderCard(
      environmentStatusFixture({
        setup: { stage: "moving_settings", state: "running" },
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
    });

    renderCard(status, {});

    expect(screen.getByTestId("host-settings-card-progress")).toBeTruthy();
    expect(screen.queryByTestId("host-settings-card-move-stopped")).toBeNull();
    expect(moveHasStopped(status)).toBe(false);
    expect(moveIsRunning(status)).toBe(true);
    expect(moveDiagnosticsExport(status, null, 0).stopReason).toBeNull();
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

    const trigger = screen.getByRole("combobox", { name: "Environment" });
    expect(within(trigger).getByText("Old laptop")).toBeTruthy();
    expect(within(trigger).queryByText("Local")).toBeNull();
    expect(
      within(trigger).getByText("its own settings, not in Personal yet"),
    ).toBeTruthy();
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

  it("shows the team's fixed Settings source in the disabled selector", () => {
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

    const selector = screen.getByRole("combobox", { name: "Environment" });
    expect(selector.textContent).toBe("Designers");
    expect(selector.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Runs Designers")).toBeTruthy();
  });

  it("says Runs and the team name on a team-owned computer, and the selector value is that name", () => {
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

    const selector = screen.getByRole("combobox", { name: "Environment" });
    expect(screen.getByText("Runs Designers")).toBeTruthy();
    expect(selector.textContent).toBe("Designers");
  });

  it("opens the Stop sharing review when the host's own settings are selected", async () => {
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

    fireEvent.keyDown(screen.getByRole("combobox", { name: "Environment" }), {
      key: "ArrowDown",
    });
    fireEvent.click(await screen.findByRole("option", { name: /^Old laptop/ }));

    expect(
      await screen.findByTestId("stop-sharing-managed-empty"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("stop-sharing-confirm").hasAttribute("disabled"),
    ).toBe(false);
  });

  it("shows the host name and its detail after every plane stopped using Personal", () => {
    renderCard(
      environmentStatusFixture({
        principal: null,
        planes: { records: "stopped", broker: "stopped", room: "stopped" },
        stoppedAt: STOPPED_AT,
      }),
      {},
    );

    const trigger = screen.getByRole("combobox", { name: "Environment" });
    expect(within(trigger).getByText("Old laptop")).toBeTruthy();
    expect(within(trigger).queryByText("Local")).toBeNull();
    expect(
      within(trigger).getByText("its own settings, not in Personal yet"),
    ).toBeTruthy();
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
});

describe("<HostOverviewSettingsCard /> for a sandbox", () => {
  const SANDBOX_HOST_ID = "sbx-host-1";
  /** The sandbox's own id, which the server's routes take: not its host's. */
  const SANDBOX_ID = "sbx_give_1";
  const SANDBOX_GENERATION = 5;
  /** The follow-up wait the brief fixes: a pending confirm is sent again after 2 s. */
  const FOLLOW_INTERVAL_MS = 2_000;
  const RECEIPT =
    "Old laptop now belongs to Admin team. Any Admin or Editor of the team can claim it as their own.";
  const OFFERED = (offer: "give" | "take-back" | null): HostScopeSandbox => ({
    state: "awake",
    frozen: false,
    summary: sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST_ID,
      ...(offer === null ? {} : { ownerChange: { offer } }),
    }),
    teamOwned: false,
    ownerKind: "user",
  });
  const NOT_BUSY = {
    "environment.previewLocalFacts": () => ({
      activeTurns: 0,
      terminals: null,
    }),
  } satisfies MockHandlerMap<HostRpcRegistry>;

  function renderSandboxCard(offer: "give" | "take-back" | null): QueryClient {
    setEnvironmentDirectory(
      [GIVE_DIRECTORY_ROW],
      [[GIVE_ENVIRONMENT_ID, "admin"]],
    );
    giveOwnerRead = (hostId) =>
      Promise.resolve({
        kind: "ok",
        host: {
          hostId,
          owner: { kind: "user", id: "user-a" },
          kind: "sandbox",
          sharingGeneration: SANDBOX_GENERATION,
          environmentId: null,
        },
      });
    return renderCardWithBinding(environmentStatusFixture({}), NOT_BUSY, {
      binding: { ...PERSONAL_BINDING, hostId: SANDBOX_HOST_ID },
      retrySupported: true,
      owner: CURRENT_USER,
      isLocalMachine: false,
      hostId: SANDBOX_HOST_ID,
      previewLocalFactsSupported: true,
      sandbox: OFFERED(offer),
    });
  }

  async function chooseAdminTeam(): Promise<void> {
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Environment" }), {
      key: "ArrowDown",
    });
    fireEvent.click(await screen.findByRole("option", { name: /Admin team/ }));
    await screen.findByRole("dialog");
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Confirm at this computer" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
  }

  function confirmButton(): HTMLElement {
    return screen.getByRole("button", { name: "Confirm at this computer" });
  }

  const ok = (
    outcome: "available" | "done" | "pending",
  ): Promise<SandboxOwnershipFetchResult> =>
    Promise.resolve({ kind: "ok", outcome });
  const refused = (code: string): Promise<SandboxOwnershipFetchResult> =>
    Promise.resolve({
      kind: "refused",
      status: 409,
      code,
      reason: null,
      shortfallMc: null,
      newRateMcPerHour: null,
      currentAwakeBurnMcPerHour: null,
      message: null,
    });

  it("offers no team to a person's sandbox whose summary offers no Give", async () => {
    const queryClient = renderSandboxCard(null);
    // Any team list the card asks for has answered before the options open.
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Environment" }), {
      key: "ArrowDown",
    });
    await screen.findAllByRole("option");
    expect(screen.queryByRole("option", { name: /Admin team/ })).toBeNull();
  });

  it("offers no team to a person's sandbox the server holds for an owner change", async () => {
    setEnvironmentDirectory(
      [GIVE_DIRECTORY_ROW],
      [[GIVE_ENVIRONMENT_ID, "admin"]],
    );
    const held = OFFERED(null);
    const queryClient = renderCardWithBinding(
      environmentStatusFixture({}),
      NOT_BUSY,
      {
        binding: { ...PERSONAL_BINDING, hostId: SANDBOX_HOST_ID },
        retrySupported: true,
        owner: CURRENT_USER,
        isLocalMachine: false,
        hostId: SANDBOX_HOST_ID,
        previewLocalFactsSupported: true,
        sandbox: {
          ...held,
          state: "stopped",
          summary: sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST_ID,
            state: "stopped",
            ownerChangeHeld: true,
          }),
        },
      },
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Environment" }), {
      key: "ArrowDown",
    });
    await screen.findAllByRole("option");
    expect(screen.queryByRole("option", { name: /Admin team/ })).toBeNull();
  });

  it("shows the sandbox's four lines without the restart line, and sends one preview and one confirm with the generation and the hash", async () => {
    ownershipAnswer = (step) =>
      ok(step.kind === "preview" ? "available" : "done");
    renderSandboxCard("give");
    await chooseAdminTeam();

    const dialog = screen.getByRole("dialog");
    for (const line of TEAM_TRANSFER_SANDBOX_DISCLOSURE)
      expect(within(dialog).getByText(line)).toBeTruthy();
    expect(
      within(dialog).queryByText("Traycer restarts once on this computer."),
    ).toBeNull();

    fireEvent.click(confirmButton());
    expect(await screen.findByText(RECEIPT)).toBeTruthy();

    expect(ownershipSteps.map((step) => step.kind)).toEqual([
      "preview",
      "confirm",
    ]);
    expect(ownershipSteps.map((step) => step.sandboxId)).toEqual([
      SANDBOX_ID,
      SANDBOX_ID,
    ]);
    expect(ownershipSteps[0]?.request).toEqual({
      direction: "give",
      observedSharingGeneration: SANDBOX_GENERATION,
      targetEnvironmentId: GIVE_ENVIRONMENT_ID,
    });
    expect(ownershipSteps[1]?.request).toEqual({
      direction: "give",
      observedSharingGeneration: SANDBOX_GENERATION,
      give: {
        targetEnvironmentId: GIVE_ENVIRONMENT_ID,
        disclosureVersion: 4,
        disclosureHash:
          "1cadc01109c4207e5987a03064d0711df37fae83f825678499bcc67caff1a66a",
      },
    });
    expect(ownershipSteps[1]?.request).not.toHaveProperty("teamLabel");
  });

  it("sends a pending confirm again only after the follow interval", async () => {
    let confirms = 0;
    ownershipAnswer = (step) => {
      if (step.kind === "preview") return ok("available");
      confirms += 1;
      return ok(confirms === 1 ? "pending" : "done");
    };
    renderSandboxCard("give");
    await chooseAdminTeam();

    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    try {
      fireEvent.click(confirmButton());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(ownershipSteps.map((step) => step.kind)).toEqual([
        "preview",
        "confirm",
      ]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(FOLLOW_INTERVAL_MS - 1);
      });
      expect(ownershipSteps).toHaveLength(2);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(ownershipSteps.map((step) => step.kind)).toEqual([
        "preview",
        "confirm",
        "confirm",
      ]);
    } finally {
      vi.useRealTimers();
    }
    expect(await screen.findByText(RECEIPT)).toBeTruthy();
  });

  it.each([
    [
      "owner_change_unavailable",
      "Giving this computer to Admin team was not finished.",
    ],
    [
      "sandbox_busy",
      "It's in use (an agent turn or a running shell), so it stays awake.",
    ],
  ])("says what a %s refusal means", async (code, line) => {
    ownershipAnswer = (step) =>
      step.kind === "preview" ? ok("available") : refused(code);
    renderSandboxCard("give");
    await chooseAdminTeam();
    fireEvent.click(confirmButton());
    expect(await screen.findByText(line)).toBeTruthy();
    expect(screen.queryByText(RECEIPT)).toBeNull();
  });

  it("says the ownership could not be confirmed, keeps Confirm disabled and sends nothing, when the read has no sharing generation", async () => {
    renderSandboxCard("give");
    giveOwnerRead = (hostId) =>
      Promise.resolve({
        kind: "ok",
        host: {
          hostId,
          owner: { kind: "user", id: "user-a" },
          kind: "sandbox",
          sharingGeneration: null,
          environmentId: null,
        },
      });
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Environment" }), {
      key: "ArrowDown",
    });
    fireEvent.click(await screen.findByRole("option", { name: /Admin team/ }));

    expect(
      await screen.findByText(
        "Could not confirm this computer's ownership. Refresh its Overview.",
      ),
    ).toBeTruthy();
    const confirm = confirmButton();
    expect(confirm.hasAttribute("disabled")).toBe(true);
    fireEvent.click(confirm);
    expect(ownershipSteps).toEqual([]);
  });

  it("sends one preview and one confirm for two presses of Confirm", async () => {
    const preview = Promise.withResolvers<SandboxOwnershipFetchResult>();
    ownershipAnswer = (step) =>
      step.kind === "preview" ? preview.promise : ok("done");
    renderSandboxCard("give");
    await chooseAdminTeam();

    fireEvent.click(confirmButton());
    fireEvent.click(confirmButton());
    preview.resolve({ kind: "ok", outcome: "available" });

    expect(await screen.findByText(RECEIPT)).toBeTruthy();
    expect(ownershipSteps.map((step) => step.kind)).toEqual([
      "preview",
      "confirm",
    ]);
  });

  const GIVING = "Giving this computer to Admin team";
  const NOT_FINISHED = "Giving this computer to Admin team was not finished.";

  it("keeps the card's giving line after the dialog closes, until the confirm answers done", async () => {
    const confirm = Promise.withResolvers<SandboxOwnershipFetchResult>();
    ownershipAnswer = (step) =>
      step.kind === "preview" ? ok("available") : confirm.promise;
    renderSandboxCard("give");
    await chooseAdminTeam();

    fireEvent.click(confirmButton());
    expect(await screen.findByText(GIVING)).toBeTruthy();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText(GIVING)).toBeTruthy();

    await act(async () => {
      confirm.resolve({ kind: "ok", outcome: "done" });
      await confirm.promise;
    });
    await waitFor(() => expect(screen.queryByText(GIVING)).toBeNull());
    expect(
      screen.queryByTestId("host-settings-card-give-not-finished"),
    ).toBeNull();
  });

  it("shows the not-finished line on the card when the Give is refused owner_change_unavailable", async () => {
    ownershipAnswer = (step) =>
      step.kind === "preview"
        ? ok("available")
        : refused("owner_change_unavailable");
    renderSandboxCard("give");
    await chooseAdminTeam();
    fireEvent.click(confirmButton());

    const line = await screen.findByTestId(
      "host-settings-card-give-not-finished",
    );
    expect(line.textContent).toBe(NOT_FINISHED);
    expect(screen.queryByText(GIVING)).toBeNull();
  });

  it.each([
    ["pending", () => ok("pending")],
    [
      "a lost answer",
      () =>
        Promise.resolve<SandboxOwnershipFetchResult>({
          kind: "network-error",
          detail: "connection lost",
        }),
    ],
  ])(
    "follows %s past the old five minutes and ends done with no failure line",
    async (_name, unfinished) => {
      const SIX_MINUTES_MS = 6 * 60_000;
      let confirms = 0;
      ownershipAnswer = (step) => {
        if (step.kind === "preview") return ok("available");
        confirms += 1;
        return confirms <= SIX_MINUTES_MS / FOLLOW_INTERVAL_MS + 5
          ? unfinished()
          : ok("done");
      };
      renderSandboxCard("give");
      await chooseAdminTeam();

      vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
      try {
        fireEvent.click(confirmButton());
        await act(async () => {
          await vi.advanceTimersByTimeAsync(SIX_MINUTES_MS);
        });
        expect(screen.getByText(GIVING)).toBeTruthy();
        expect(
          screen.queryByTestId("host-settings-card-give-not-finished"),
        ).toBeNull();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10 * FOLLOW_INTERVAL_MS);
        });
      } finally {
        vi.useRealTimers();
      }
      expect(await screen.findByText(RECEIPT)).toBeTruthy();
      expect(screen.queryByText(GIVING)).toBeNull();
      expect(
        screen.queryByTestId("host-settings-card-give-not-finished"),
      ).toBeNull();
    },
  );

  it("sends a confirm again two seconds after its answer was lost", async () => {
    let confirms = 0;
    ownershipAnswer = (step) => {
      if (step.kind === "preview") return ok("available");
      confirms += 1;
      return confirms === 1
        ? Promise.resolve({ kind: "network-error", detail: "connection lost" })
        : ok("done");
    };
    renderSandboxCard("give");
    await chooseAdminTeam();

    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    try {
      fireEvent.click(confirmButton());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(FOLLOW_INTERVAL_MS - 1);
      });
      expect(ownershipSteps.map((step) => step.kind)).toEqual([
        "preview",
        "confirm",
      ]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(ownershipSteps.map((step) => step.kind)).toEqual([
        "preview",
        "confirm",
        "confirm",
      ]);
    } finally {
      vi.useRealTimers();
    }
    expect(await screen.findByText(RECEIPT)).toBeTruthy();
    expect(
      screen.queryByTestId("host-settings-card-give-not-finished"),
    ).toBeNull();
  });

  it("sends no further confirm once another user signs in, and shows B no Give line", async () => {
    let confirms = 0;
    ownershipAnswer = (step) => {
      if (step.kind === "preview") return ok("available");
      confirms += 1;
      return ok("pending");
    };
    renderSandboxCard("give");
    await chooseAdminTeam();

    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    try {
      fireEvent.click(confirmButton());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(confirms).toBe(1);

      act(() => {
        useAuthStore.setState({
          contextMetadata: { userId: "user-b", username: "user-b" },
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * FOLLOW_INTERVAL_MS);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(confirms).toBe(1);
    expect(ownershipSteps.map((step) => step.kind)).toEqual([
      "preview",
      "confirm",
    ]);
    expect(screen.queryByText(GIVING)).toBeNull();
    expect(
      screen.queryByTestId("host-settings-card-give-not-finished"),
    ).toBeNull();
  });

  it("ends the follow at a confirm it cannot read, with the dialog's unreached line and no not-finished line", async () => {
    ownershipAnswer = (step) =>
      step.kind === "preview"
        ? ok("available")
        : Promise.resolve({ kind: "unreadable" });
    renderSandboxCard("give");
    await chooseAdminTeam();

    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    try {
      fireEvent.click(confirmButton());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * FOLLOW_INTERVAL_MS);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(ownershipSteps.map((step) => step.kind)).toEqual([
      "preview",
      "confirm",
    ]);
    // The answer may come from a change that committed: never "not finished".
    expect(
      await within(screen.getByRole("dialog")).findByText(
        "Couldn't reach Traycer. Try again in a moment.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(GIVING)).toBeNull();
    expect(
      screen.queryByTestId("host-settings-card-give-not-finished"),
    ).toBeNull();
  });

  it.each([
    [
      "a lost answer",
      { kind: "network-error", detail: "connection lost" } as const,
    ],
    ["an unreadable answer", { kind: "unreadable" } as const],
  ])(
    "is not a not-finished Give when the preview gets %s",
    async (_name, previewAnswer) => {
      ownershipAnswer = () => Promise.resolve(previewAnswer);
      renderSandboxCard("give");
      await chooseAdminTeam();
      fireEvent.click(confirmButton());

      expect(
        await within(screen.getByRole("dialog")).findByText(
          "Couldn't reach Traycer. Try again in a moment.",
        ),
      ).toBeTruthy();
      expect(ownershipSteps.map((step) => step.kind)).toEqual(["preview"]);
      expect(screen.queryByText(GIVING)).toBeNull();
      expect(
        screen.queryByTestId("host-settings-card-give-not-finished"),
      ).toBeNull();
    },
  );

  it.each([
    "owner_change_unavailable",
    "stale_generation",
    "sandbox_busy",
    "sandbox_transition_conflict",
    "sandbox_not_found",
  ])(
    "shows the not-finished line when the preview is refused %s",
    async (code) => {
      ownershipAnswer = () => refused(code);
      renderSandboxCard("give");
      await chooseAdminTeam();
      fireEvent.click(confirmButton());

      const line = await screen.findByTestId(
        "host-settings-card-give-not-finished",
      );
      expect(line.textContent).toBe(NOT_FINISHED);
      expect(ownershipSteps.map((step) => step.kind)).toEqual(["preview"]);
    },
  );

  it("shows no card line when the preview is refused with a code that is not an owner change's", async () => {
    ownershipAnswer = () => refused("provider_failed");
    renderSandboxCard("give");
    await chooseAdminTeam();
    fireEvent.click(confirmButton());

    await waitFor(() => expect(ownershipSteps).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText(GIVING)).toBeNull());
    expect(
      screen.queryByTestId("host-settings-card-give-not-finished"),
    ).toBeNull();
  });

  it("shows no card line when the preview is unauthorized", async () => {
    ownershipAnswer = () => Promise.resolve({ kind: "unauthorized" });
    renderSandboxCard("give");
    await chooseAdminTeam();
    fireEvent.click(confirmButton());

    expect(
      await within(screen.getByRole("dialog")).findByText(
        "Sign in again to try that.",
      ),
    ).toBeTruthy();
    expect(ownershipSteps.map((step) => step.kind)).toEqual(["preview"]);
    expect(screen.queryByText(GIVING)).toBeNull();
    expect(
      screen.queryByTestId("host-settings-card-give-not-finished"),
    ).toBeNull();
  });

  it("sends no confirm and shows no card line when the sign-in ends before the preview answers", async () => {
    const preview = Promise.withResolvers<SandboxOwnershipFetchResult>();
    ownershipAnswer = (step) =>
      step.kind === "preview" ? preview.promise : ok("done");
    renderSandboxCard("give");
    await chooseAdminTeam();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(ownershipSteps).toHaveLength(1));

    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "user-b", username: "user-b" },
      });
    });
    await act(async () => {
      preview.resolve({ kind: "ok", outcome: "available" });
      await preview.promise;
    });

    await waitFor(() => expect(screen.queryByText(GIVING)).toBeNull());
    expect(ownershipSteps.map((step) => step.kind)).toEqual(["preview"]);
    expect(
      screen.queryByTestId("host-settings-card-give-not-finished"),
    ).toBeNull();
  });

  it("shows the Give dialog no failure line when the press's sign-in ended", async () => {
    const preview = Promise.withResolvers<SandboxOwnershipFetchResult>();
    ownershipAnswer = (step) =>
      step.kind === "preview" ? preview.promise : ok("done");
    renderSandboxCard("give");
    await chooseAdminTeam();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(ownershipSteps).toHaveLength(1));

    // The same account's sign-in ends, and its page stays open to it.
    const auth = hostBindingMock.current?.auth as {
      signInCurrent: (chosen: unknown) => boolean;
    };
    auth.signInCurrent = () => false;
    await act(async () => {
      preview.resolve({ kind: "ok", outcome: "available" });
      await preview.promise;
    });

    await waitFor(() => expect(screen.queryByText(GIVING)).toBeNull());
    expect(ownershipSteps).toHaveLength(1);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByText(/sign-in ended/)).toBeNull();
    expect(within(dialog).queryAllByRole("alert")).toEqual([]);
  });
  describe("when the confirm fails", () => {
    async function pressConfirmAndCloseDialog(): Promise<
      PromiseWithResolvers<SandboxOwnershipFetchResult>
    > {
      const confirm = Promise.withResolvers<SandboxOwnershipFetchResult>();
      ownershipAnswer = (step) =>
        step.kind === "preview" ? ok("available") : confirm.promise;
      renderSandboxCard("give");
      await chooseAdminTeam();
      fireEvent.click(confirmButton());
      await waitFor(() => expect(ownershipSteps).toHaveLength(2));
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      return confirm;
    }

    async function answerConfirm(
      confirm: PromiseWithResolvers<SandboxOwnershipFetchResult>,
      answer: SandboxOwnershipFetchResult,
    ): Promise<void> {
      await act(async () => {
        confirm.resolve(answer);
        await confirm.promise;
      });
    }

    it.each([
      [
        "unreadable",
        { kind: "unreadable" } as const,
        "Couldn't reach Traycer. Try again in a moment.",
      ],
      [
        "unauthorized",
        { kind: "unauthorized" } as const,
        "Sign in again to try that.",
      ],
    ])(
      "toasts an %s confirm answered after the dialog closed",
      async (_name, answer, line) => {
        const confirm = await pressConfirmAndCloseDialog();
        await answerConfirm(confirm, answer);
        await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(line));
        expect(toasts.error).toHaveBeenCalledOnce();
      },
    );

    it("shows the dialog's line and no toast while the dialog is still open", async () => {
      const confirm = Promise.withResolvers<SandboxOwnershipFetchResult>();
      ownershipAnswer = (step) =>
        step.kind === "preview" ? ok("available") : confirm.promise;
      renderSandboxCard("give");
      await chooseAdminTeam();
      fireEvent.click(confirmButton());
      await waitFor(() => expect(ownershipSteps).toHaveLength(2));
      await answerConfirm(confirm, { kind: "unauthorized" });
      expect(
        await within(screen.getByRole("dialog")).findByText(
          "Sign in again to try that.",
        ),
      ).toBeTruthy();
      expect(toasts.error).not.toHaveBeenCalled();
    });

    it("toasts nothing for a press whose sign-in ended, after the dialog closed", async () => {
      const confirm = await pressConfirmAndCloseDialog();
      const auth = hostBindingMock.current?.auth as {
        signInCurrent: (chosen: unknown) => boolean;
      };
      auth.signInCurrent = () => false;
      await answerConfirm(confirm, { kind: "unreadable" });
      await waitFor(() => expect(screen.queryByText(GIVING)).toBeNull());
      expect(toasts.error).not.toHaveBeenCalled();
    });
  });
});

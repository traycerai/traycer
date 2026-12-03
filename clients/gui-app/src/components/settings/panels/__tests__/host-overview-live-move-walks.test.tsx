import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EnvironmentDescriptorV11,
  EnvironmentHostBinding,
} from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentMovePlanResponseV20,
  EnvironmentMoveOutcomeAnswer,
  EnvironmentMoveStageRequest,
  EnvironmentMoveStageResponse,
  EnvironmentMoveStartRequest,
} from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  type EnvironmentClientFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import type { HostRpcRegistry } from "@/lib/host";
import { HostEnvironmentSection } from "@/components/settings/panels/host-environment-section";
import { MoveSheet } from "@/components/settings/move-sheet";
import { MoveProgressDialog } from "@/components/settings/move/move-progress-dialog";
import { MOVE_DISCLOSURE_VERSION } from "@/components/settings/move-sheet-model";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { dashboardRunnerHost } from "@/components/settings/host-scope/__tests__/host-access-test-support";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import {
  mountTeamPage,
  poolSource,
  resetTeamPageHarness,
  teamHostBoundary,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  GIVE_ACCEPTANCE_ID,
  GIVE_ATTEMPT_ID,
  GIVE_PLAN,
  GIVE_TARGET,
  GIVE_TEAM_ID,
} from "@/components/settings/panels/__tests__/team-give-test-support";
import {
  GIVE_LINE,
  GIVE_STAGE,
  PERSONAL,
  PERSON_OWNER,
  TEAM,
  TEAM_OWNER,
  giveNegotiatedHostMethods,
  installGiveAcceptanceTransport,
  listedEnvironment,
  ownershipResult,
} from "@/components/settings/panels/__tests__/host-environment-section-test-support";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";

const HOST_ID = "host-a";
const HOST_NAME = "Mac mini";
const LOCAL_PLANES = {
  records: "local",
  broker: "local",
  room: "local",
} as const;
const TEAM_LISTED: EnvironmentDescriptorV11 = {
  ...listedEnvironment(TEAM),
  effectiveRole: "editor",
  providerHandle: "acme-handle",
};
const PERSONAL_LISTED = listedEnvironment(PERSONAL);
const MOVE_PLAN: EnvironmentMovePlanResponseV20 = {
  ...GIVE_PLAN,
  planHash: "c".repeat(64),
  disclosureVersion: MOVE_DISCLOSURE_VERSION,
};

const live = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    binding: HostRuntimeBinding<HostRpcRegistry> | null;
  } => ({
    client: null,
    binding: null,
  }),
);

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => live.binding,
    useHostClient: () => live.client,
  };
});

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === HOST_ID ? live.client : null,
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (entry: unknown) => (entry === null ? null : live.client),
}));

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({
    hosts: [
      hostScopeOptionFixture({
        hostId: "host-a",
        name: "Mac mini",
        isLocalMachine: true,
      }),
    ],
    activeHostId: "host-a",
  });
  return { useHostOptions: () => options };
});

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

interface LiveComputer {
  readonly queryClient: QueryClient;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly started: EnvironmentMoveStartRequest[];
  readonly startAnswer: PromiseWithResolvers<EnvironmentMoveOutcomeAnswer>;
  planReads: number;
  status: EnvironmentStatusResponseV13;
  owner: typeof PERSON_OWNER;
  refuseTeamPlan: boolean;
  refusePersonalPlan: boolean;
}

function moveRefusal(): HostRpcError {
  return new HostRpcError({
    code: "E_MOVE_NOT_AWAITING",
    message: "No move is waiting for you to accept it.",
    requestId: "plan-refused",
    method: "environment.move.plan",
    fatalDetails: null,
  });
}

function localStatus(
  overrides: Partial<EnvironmentStatusResponseV13>,
): EnvironmentStatusResponseV13 {
  return environmentStatusFixture({
    principal: null,
    planes: LOCAL_PLANES,
    ...overrides,
  });
}

function movedPersonalStatus(
  overrides: Partial<EnvironmentStatusResponseV13>,
): EnvironmentStatusResponseV13 {
  return environmentStatusFixture({
    principal: { kind: "personal" },
    planes: { records: "moved", broker: "moved", room: "moved" },
    consent: { acceptedAt: 1, planHash: MOVE_PLAN.planHash },
    setup: { stage: "done", state: "done" },
    ...overrides,
  });
}

function teamBinding(): EnvironmentHostBinding {
  return {
    hostId: HOST_ID,
    environment: TEAM,
    explicit: true,
    enrolledByUserId: "user-enroller",
    canUnbind: false,
  };
}

function listedEnvironments(): {
  environments: EnvironmentDescriptorV11[];
} {
  return { environments: [PERSONAL_LISTED, TEAM_LISTED] };
}

function handlersFor(computer: LiveComputer): MockHandlerMap<HostRpcRegistry> {
  return {
    "environment.list": listedEnvironments,
    "environment.host.list": () => ({ hosts: [] }),
    "environment.status": () => computer.status,
    "environment.host.read": () => ({
      ...(computer.status.principal?.kind === "team"
        ? teamBinding()
        : {
            hostId: HOST_ID,
            environment: PERSONAL,
            explicit: false,
            enrolledByUserId: null,
            canUnbind: false,
          }),
      sharingGeneration: null,
    }),
    "environment.move.plan": (request) => {
      computer.planReads += 1;
      if (computer.started.length > 0 && request.target.kind === "team")
        throw moveRefusal();
      if (computer.refuseTeamPlan && request.target.kind === "team")
        throw moveRefusal();
      if (computer.refusePersonalPlan && request.target.kind === "personal")
        throw moveRefusal();
      if (request.target.kind === "team") return GIVE_PLAN;
      return MOVE_PLAN;
    },
    "environment.move.stage": (request) =>
      request.target.kind === "team" ? GIVE_STAGE : personalStage(request),
    "environment.move.start": (request) => {
      computer.started.push(request);
      return computer.startAnswer.promise;
    },
    "environment.previewLocalFacts": () => ({ activeTurns: 0, terminals: 0 }),
  };
}

function personalStage(
  request: EnvironmentMoveStageRequest,
): EnvironmentMoveStageResponse {
  return {
    evidence: {
      attemptId: GIVE_ATTEMPT_ID,
      planHash: MOVE_PLAN.planHash,
      planRevision: MOVE_PLAN.planRevision,
      hostVersion: MOVE_PLAN.hostVersion,
      itemCount: MOVE_PLAN.rows.moves.length,
      keyChoices: request.keyChoices,
      sourceHostId: HOST_ID,
      sharingGeneration: 1,
      targetKind: "personal",
      environmentId: PERSONAL.environmentId,
      disclosureVersion: MOVE_PLAN.disclosureVersion,
    },
    authorization: { manifestHash: "d".repeat(64) },
  };
}

function mountLiveWalk(
  status: EnvironmentStatusResponseV13,
  refusePersonalPlan: boolean,
): LiveComputer {
  const authHandlers: MockHandlerMap<HostRpcRegistry> = {
    "environment.list": listedEnvironments,
    "environment.host.list": () => ({ hosts: [] }),
  };
  const teamPage = mountTeamPage(poolSource("editor"), authHandlers);
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: "user-me", userName: "Me", email: "me@example.com" },
    contextMetadata: { userId: "user-me", username: "me" },
    shareableTeams: [
      { teamId: GIVE_TEAM_ID, slug: "acme-handle", avatarUrl: null },
    ],
    subscriptionStatus: null,
  });
  let clientFixture: EnvironmentClientFixture | null = null;
  const computer: LiveComputer = {
    get queryClient() {
      return teamPage.queryClient;
    },
    get messenger() {
      if (clientFixture === null)
        throw new Error("The computer messenger is unavailable");
      return clientFixture.messenger;
    },
    started: [],
    startAnswer: Promise.withResolvers<EnvironmentMoveOutcomeAnswer>(),
    planReads: 0,
    status,
    owner: PERSON_OWNER,
    refuseTeamPlan: false,
    refusePersonalPlan,
  };
  vi.spyOn(teamPage.auth, "currentAuthEra").mockReturnValue({
    identity: "user-me",
    credentialGeneration: 1,
  });
  vi.spyOn(teamPage.auth, "readHostOwnership").mockImplementation(() =>
    Promise.resolve(ownershipResult(computer.owner)),
  );
  clientFixture = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: handlersFor(computer),
  });
  live.binding = teamHostBoundary.binding;
  live.client = clientFixture.client;
  giveNegotiatedHostMethods();
  const scope = hostScopeFixture({
    status: "following",
    host: hostScopeOptionFixture({
      hostId: HOST_ID,
      name: HOST_NAME,
      isLocalMachine: true,
    }),
    client: clientFixture.client,
  });
  render(
    <teamPage.Wrapper>
      <RunnerHostContext.Provider value={dashboardRunnerHost()}>
        <HostEnvironmentSection
          scope={scope}
          hostName={HOST_NAME}
          shownFromRow={false}
        />
        <MoveSheet />
        <MoveProgressDialog />
      </RunnerHostContext.Provider>
    </teamPage.Wrapper>,
  );
  return computer;
}

async function updateStatus(
  computer: LiveComputer,
  status: EnvironmentStatusResponseV13,
): Promise<void> {
  const priorReads = computer.messenger.calls.filter(
    (call) => call.method === "environment.status",
  ).length;
  computer.status = status;
  await act(async () => {
    await computer.queryClient.invalidateQueries({
      queryKey: hostQueryKeys.methodScope(HOST_ID, "environment.status"),
    });
  });
  const reads = computer.messenger.calls.filter(
    (call) => call.method === "environment.status",
  );
  expect(reads.length).toBeGreaterThan(priorReads);
  expect(
    computer.queryClient.getQueryData<EnvironmentStatusResponseV13>(
      hostQueryKeys.method(HOST_ID, "environment.status", {}),
    ),
  ).toEqual(status);
}

function waitForSheetClosed(): Promise<void> {
  const closed = Promise.withResolvers<void>();
  const unsubscribe = useMoveSheetStore.subscribe((state) => {
    if (state.target === null) closed.resolve();
  });
  if (useMoveSheetStore.getState().target === null) closed.resolve();
  return closed.promise.finally(unsubscribe);
}

function resetStores(): void {
  useMoveSheetStore.setState({ target: null });
  useMoveProgressDialogStore.setState({ target: null });
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
    shareableTeams: [],
    subscriptionStatus: null,
  });
}

let renderUpdateWarning: boolean;

beforeEach(() => {
  renderUpdateWarning = false;
  vi.spyOn(console, "error").mockImplementation(
    (...args: Parameters<typeof console.error>) => {
      if (
        args.some((arg: unknown) =>
          String(arg).includes("Cannot update a component"),
        )
      )
        renderUpdateWarning = true;
    },
  );
});

afterEach(() => {
  cleanup();
  resetStores();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  live.client = null;
  live.binding = null;
  const sawRenderUpdateWarning = renderUpdateWarning;
  vi.restoreAllMocks();
  expect(sawRenderUpdateWarning).toBe(false);
});

describe("the live Overview status and Move dialogs", () => {
  it("adopts a same-team give and keeps its receipt after close", async () => {
    const computer = mountLiveWalk(movedPersonalStatus({}), false);
    const select = await screen.findByRole("combobox", {
      name: "Environment",
    });
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /^Acme/ }));
    const dialog = await screen.findByRole("dialog");
    computer.refuseTeamPlan = true;
    await updateStatus(
      computer,
      movedPersonalStatus({
        move: {
          state: "running",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
          target: GIVE_TARGET,
        },
      }),
    );
    await act(async () => {
      await computer.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.move.plan"),
      });
    });

    await within(dialog).findByTestId("team-computer-transfer-progress");
    expect(
      within(dialog)
        .getByRole("button", { name: "Cancel" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(dialog).queryByText("No move is waiting for you to accept it."),
    ).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(computer.started).toHaveLength(0);
    expect(
      computer.messenger.calls.some(
        (call) => call.method === "environment.move.stop",
      ),
    ).toBe(false);

    computer.owner = TEAM_OWNER;
    await updateStatus(
      computer,
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Acme" },
        setup: { stage: "done", state: "done" },
        consent: { acceptedAt: 1, planHash: MOVE_PLAN.planHash },
        move: {
          state: "done",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
          target: GIVE_TARGET,
        },
      }),
    );
    const auth = teamHostBoundary.auth;
    if (auth === null) throw new Error("The team auth fixture is unavailable");
    await act(async () => {
      await computer.queryClient.invalidateQueries({
        queryKey: authQueryKeys.hostOwnership(auth, "user-me", HOST_ID),
      });
    });
    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
    expect(screen.getAllByText(GIVE_LINE)).toHaveLength(1);
  });

  it("keeps another team's give generic, then closes it", async () => {
    const computer = mountLiveWalk(movedPersonalStatus({}), false);
    const select = await screen.findByRole("combobox", {
      name: "Environment",
    });
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /^Acme/ }));
    const dialog = await screen.findByRole("dialog");
    computer.refuseTeamPlan = true;
    const otherTarget = {
      kind: "team",
      environmentId: "env-other",
      teamId: "team-other",
    } as const;
    await updateStatus(
      computer,
      movedPersonalStatus({
        move: {
          state: "running",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
          target: otherTarget,
        },
      }),
    );
    await act(async () => {
      await computer.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.move.plan"),
      });
    });

    await within(dialog).findByTestId("team-computer-transfer-progress");
    const dialogText = dialog.textContent;
    expect(dialogText).toContain("Use Mac mini for Acme?");
    expect(dialogText.split("Acme")).toHaveLength(2);
    expect(
      within(dialog)
        .getByRole("button", { name: "Cancel" })
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(
      within(dialog).queryByText("No move is waiting for you to accept it."),
    ).toBeNull();

    await updateStatus(
      computer,
      movedPersonalStatus({
        move: {
          state: "done",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
          target: otherTarget,
        },
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(computer.started).toHaveLength(0);
    expect(screen.queryByText(GIVE_LINE)).toBeNull();
  });

  it("keeps a card-started give dialog through running, then shows its receipt after close", async () => {
    const computer = mountLiveWalk(movedPersonalStatus({}), false);
    await screen.findByRole("combobox", { name: "Environment" });
    const select = screen.getByRole("combobox", { name: "Environment" });
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /^Acme/ }));
    const dialog = await screen.findByRole("dialog");
    const confirm = await screen.findByRole("button", {
      name: "Confirm at this computer",
    });
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
    installGiveAcceptanceTransport(() => true, []);

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Confirm at this computer" }),
    );
    await waitFor(() => expect(computer.started).toHaveLength(1));
    computer.status = movedPersonalStatus({
      move: {
        state: "running",
        attemptId: GIVE_ATTEMPT_ID,
        acceptanceId: GIVE_ACCEPTANCE_ID,
        target: GIVE_TARGET,
      },
    });
    await act(async () => {
      computer.startAnswer.resolve({
        state: "running",
        attemptId: GIVE_ATTEMPT_ID,
        acceptanceId: GIVE_ACCEPTANCE_ID,
      });
      await computer.startAnswer.promise;
    });
    await waitFor(() => expect(computer.planReads).toBeGreaterThan(1));
    await updateStatus(
      computer,
      movedPersonalStatus({
        move: {
          state: "running",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
          target: GIVE_TARGET,
        },
      }),
    );
    expect(
      await screen.findByTestId("team-computer-transfer-progress"),
    ).toBeTruthy();
    expect(
      screen.queryByText("No move is waiting for you to accept it."),
    ).toBeNull();
    const heldSelect = within(
      screen.getByTestId("host-settings-source"),
    ).getByRole("combobox", { hidden: true });
    expect(heldSelect.hasAttribute("disabled")).toBe(true);

    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      computer.messenger.calls.filter(
        (call) => call.method === "environment.move.stop",
      ),
    ).toHaveLength(0);

    computer.owner = TEAM_OWNER;
    await updateStatus(
      computer,
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Acme" },
        setup: { stage: "done", state: "done" },
        planes: { records: "moved", broker: "moved", room: "moved" },
        consent: { acceptedAt: 1, planHash: MOVE_PLAN.planHash },
        move: {
          state: "done",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
          target: GIVE_TARGET,
        },
      }),
    );
    const auth = teamHostBoundary.auth;
    if (auth === null) throw new Error("The team auth fixture is unavailable");
    await act(async () => {
      await computer.queryClient.invalidateQueries({
        queryKey: authQueryKeys.hostOwnership(auth, "user-me", HOST_ID),
      });
    });
    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
    expect(screen.getAllByText(GIVE_LINE)).toHaveLength(1);
  });

  it("moves from the card into the progress dialog as status goes moving then done", async () => {
    const computer = mountLiveWalk(localStatus({}), false);
    await screen.findByRole("combobox", { name: "Environment" });
    const select = screen.getByRole("combobox", { name: "Environment" });
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /^Personal/ }));
    expect(await screen.findByText("Move Mac mini to Personal?")).toBeTruthy();
    installGiveAcceptanceTransport(() => true, []);

    const accept = await screen.findByTestId("move-sheet-accept");
    await waitFor(() => expect(accept.hasAttribute("disabled")).toBe(false));
    fireEvent.click(accept);
    await waitFor(() => expect(computer.started).toHaveLength(1));
    computer.status = localStatus({
      setup: { stage: "moving_settings", state: "running" },
      move: {
        state: "running",
        attemptId: GIVE_ATTEMPT_ID,
        acceptanceId: GIVE_ACCEPTANCE_ID,
        target: { kind: "personal" },
      },
    });
    await act(async () => {
      computer.startAnswer.resolve({
        state: "running",
        attemptId: GIVE_ATTEMPT_ID,
        acceptanceId: GIVE_ACCEPTANCE_ID,
      });
      await computer.startAnswer.promise;
    });
    expect(await screen.findByTestId("move-progress-dialog")).toBeTruthy();
    await updateStatus(
      computer,
      localStatus({
        setup: { stage: "moving_settings", state: "running" },
        move: {
          state: "running",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
          target: { kind: "personal" },
        },
      }),
    );
    expect(await screen.findByTestId("move-progress-dialog")).toBeTruthy();
    expect(useMoveSheetStore.getState().target).toBeNull();
    expect(useMoveProgressDialogStore.getState().target).toEqual({
      hostId: HOST_ID,
      hostName: HOST_NAME,
    });

    await updateStatus(
      computer,
      environmentStatusFixture({
        consent: {
          acceptedAt: Date.UTC(2026, 10, 1),
          planHash: MOVE_PLAN.planHash,
        },
        setup: { stage: "done", state: "done" },
        move: {
          state: "done",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
          target: { kind: "personal" },
        },
      }),
    );
    expect(await screen.findByText("Mac mini is on Personal")).toBeTruthy();
  });

  it("closes an open Move sheet when a give finishes to a team", async () => {
    const computer = mountLiveWalk(movedPersonalStatus({}), false);
    await screen.findByRole("combobox", { name: "Environment" });
    act(() => {
      useMoveSheetStore.getState().openSheet({
        hostId: HOST_ID,
        hostName: HOST_NAME,
      });
    });
    expect(await screen.findByText("Move Mac mini to Personal?")).toBeTruthy();

    await updateStatus(
      computer,
      movedPersonalStatus({
        move: {
          state: "running",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
          target: GIVE_TARGET,
        },
      }),
    );
    expect(useMoveSheetStore.getState().target).not.toBeNull();

    computer.refusePersonalPlan = true;
    computer.owner = TEAM_OWNER;
    const sheetClosed = waitForSheetClosed();
    await updateStatus(
      computer,
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Acme" },
        setup: { stage: "done", state: "done" },
        consent: { acceptedAt: 1, planHash: MOVE_PLAN.planHash },
        move: {
          state: "done",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
          target: GIVE_TARGET,
        },
      }),
    );
    await act(async () => {
      await computer.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.move.plan"),
      });
    });
    await sheetClosed;

    expect(useMoveProgressDialogStore.getState().target).toBeNull();
    expect(screen.queryByTestId("move-progress-dialog")).toBeNull();
    expect(screen.queryByTestId("move-sheet-not-awaiting")).toBeNull();
    expect(
      screen.queryByText("No move is waiting for you to accept it."),
    ).toBeNull();
  });

  it("holds the card during a give started elsewhere and releases it when that attempt ends", async () => {
    const computer = mountLiveWalk(
      movedPersonalStatus({
        move: {
          state: "running",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
          target: GIVE_TARGET,
        },
      }),
      true,
    );
    const select = await screen.findByRole("combobox", { name: "Environment" });
    expect(select.hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(select, { key: "ArrowDown" });
    expect(screen.queryByRole("option", { name: /^Personal/ })).toBeNull();

    act(() => {
      useMoveSheetStore
        .getState()
        .openSheet({ hostId: HOST_ID, hostName: HOST_NAME });
    });
    await waitForSheetClosed();
    expect(useMoveProgressDialogStore.getState().target).toBeNull();
    expect(screen.queryByTestId("move-sheet-not-awaiting")).toBeNull();
    expect(computer.started).toHaveLength(0);

    await updateStatus(
      computer,
      movedPersonalStatus({
        setup: { stage: "moving_settings", state: "awaiting_consent" },
        move: {
          state: "needs_person",
          reason: "consumed",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
          target: GIVE_TARGET,
        },
      }),
    );
    const released = screen.getByRole("combobox", { name: "Environment" });
    expect(released.hasAttribute("disabled")).toBe(false);
    fireEvent.keyDown(released, { key: "ArrowDown" });
    expect(
      await screen.findByRole("option", { name: /^Personal/ }),
    ).toBeTruthy();
  });

  it("shows an ended-attempt line on an already-Personal host", async () => {
    const computer = mountLiveWalk(
      movedPersonalStatus({
        move: {
          state: "needs_person",
          reason: "consumed",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
          target: GIVE_TARGET,
        },
      }),
      true,
    );
    await screen.findByRole("combobox", { name: "Environment" });
    act(() => {
      useMoveSheetStore.getState().openSheet({
        hostId: HOST_ID,
        hostName: HOST_NAME,
      });
    });

    const line = await screen.findByTestId("move-sheet-not-awaiting");
    expect(
      within(line).getByText(
        "Mac mini has no move waiting to start, so nothing moved.",
      ),
    ).toBeTruthy();
    expect(within(line).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(useMoveSheetStore.getState().target).not.toBeNull();
    expect(useMoveProgressDialogStore.getState().target).toBeNull();
    expect(
      screen.queryByText("No move is waiting for you to accept it."),
    ).toBeNull();
    expect(
      computer.messenger.calls.some(
        (call) => call.method === "environment.status",
      ),
    ).toBe(true);
  });
});

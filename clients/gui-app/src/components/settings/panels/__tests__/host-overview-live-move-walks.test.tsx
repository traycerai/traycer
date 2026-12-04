import { toast } from "sonner";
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

let includeListedTeam = true;

function listedEnvironments(): {
  environments: EnvironmentDescriptorV11[];
} {
  return {
    environments: includeListedTeam
      ? [PERSONAL_LISTED, TEAM_LISTED]
      : [PERSONAL_LISTED],
  };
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
  includeListedTeam = true;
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
    await screen.findByRole("dialog");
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

    const givingDialog = await screen.findByTestId("give-under-way-dialog");
    expect(
      within(givingDialog).getByText(`Giving ${HOST_NAME} to Acme`),
    ).toBeTruthy();
    expect(
      within(givingDialog).getByText("Traycer restarts once on this computer."),
    ).toBeTruthy();
    expect(
      within(givingDialog)
        .getByRole("progressbar")
        .getAttribute("aria-valuenow"),
    ).toBeNull();
    expect(
      within(givingDialog).queryByText(
        "No move is waiting for you to accept it.",
      ),
    ).toBeNull();

    fireEvent.click(
      within(givingDialog).getByRole("button", { name: "Close" }),
    );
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
    expect(screen.getByText("Use Mac mini for Acme?")).toBeTruthy();
    expect(screen.getByText("Giving this computer to Acme")).toBeTruthy();
    expect(screen.queryByTestId("give-under-way-dialog")).toBeNull();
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
    expect(screen.queryByText("Giving this computer to Acme")).toBeNull();
    expect(screen.queryByTestId("give-under-way-dialog")).toBeNull();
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
    expect(screen.getByTestId("host-settings-card-progress").textContent).toBe(
      "Moving this computer's settings to Personal",
    );
    expect(screen.getByText("Moving Mac mini to Personal")).toBeTruthy();
    expect(screen.queryByText("Giving this computer to Acme")).toBeNull();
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

describe("a give under way in a window that did not start it", () => {
  function giveMove(
    state: "running" | "retry" | "done" | "needs_person",
  ): NonNullable<EnvironmentStatusResponseV13["move"]> {
    const ids = {
      attemptId: GIVE_ATTEMPT_ID,
      acceptanceId: GIVE_ACCEPTANCE_ID,
      target: GIVE_TARGET,
    };
    if (state === "retry") return { ...ids, state, cause: "retry" };
    if (state === "needs_person") return { ...ids, state, reason: "consumed" };
    return { ...ids, state };
  }

  it.each(["running", "retry"] as const)(
    "holds the card while a give is %s",
    async (state) => {
      const computer = mountLiveWalk(
        movedPersonalStatus({ move: giveMove(state) }),
        false,
      );
      expect(
        await screen.findByText("Giving this computer to Acme"),
      ).toBeTruthy();
      expect(screen.getByText("Details")).toBeTruthy();
      const select = screen.getByRole("combobox", { name: "Environment" });
      expect(select.hasAttribute("disabled")).toBe(true);
      expect(within(select).getByText("Personal")).toBeTruthy();
      expect(computer.started).toEqual([]);
    },
  );

  it("releases the card when a give needs a person", async () => {
    const error = vi.spyOn(toast, "error");
    const success = vi.spyOn(toast, "success");
    const computer = mountLiveWalk(
      movedPersonalStatus({ move: giveMove("needs_person") }),
      false,
    );
    expect(
      await screen.findByText("Giving this computer to Acme was not finished."),
    ).toBeTruthy();
    const select = screen.getByRole("combobox", { name: "Environment" });
    expect(select.hasAttribute("disabled")).toBe(false);
    expect(screen.getAllByText("Runs Personal").length).toBeGreaterThan(0);
    expect(error).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(computer.started).toEqual([]);
  });

  it.each(["done", "cleared"] as const)(
    "shows ownership and one receipt when a give is %s",
    async (ending) => {
      const computer = mountLiveWalk(
        movedPersonalStatus({ move: giveMove("running") }),
        false,
      );
      await screen.findByText("Giving this computer to Acme");
      computer.owner = TEAM_OWNER;
      await updateStatus(
        computer,
        movedPersonalStatus({
          move: ending === "done" ? giveMove("done") : null,
        }),
      );
      expect(
        await screen.findByText("This computer belongs to Acme."),
      ).toBeTruthy();
      expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
      expect(screen.getAllByText(GIVE_LINE)).toHaveLength(1);
      expect(
        screen
          .getByRole("combobox", { name: "Environment" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(computer.started).toEqual([]);
    },
  );

  it("releases a cleared give when the owner is still the person", async () => {
    const error = vi.spyOn(toast, "error");
    const success = vi.spyOn(toast, "success");
    const computer = mountLiveWalk(
      movedPersonalStatus({ move: giveMove("running") }),
      false,
    );
    await screen.findByText("Giving this computer to Acme");
    await updateStatus(computer, movedPersonalStatus({ move: null }));
    expect(
      await screen.findByText("Giving this computer to Acme was not finished."),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("combobox", { name: "Environment" })
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(error).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(computer.started).toEqual([]);
  });

  it("keeps a cleared give held while the owner read cannot answer", async () => {
    const computer = mountLiveWalk(
      movedPersonalStatus({ move: giveMove("running") }),
      false,
    );
    await screen.findByText("Giving this computer to Acme");
    const auth = teamHostBoundary.auth;
    if (auth === null) throw new Error("The team auth fixture is unavailable");
    const readsBefore = vi.mocked(auth.readHostOwnership).mock.calls.length;
    vi.mocked(auth.readHostOwnership).mockResolvedValue(
      ownershipResult(undefined),
    );
    await updateStatus(computer, movedPersonalStatus({ move: null }));
    await waitFor(() =>
      expect(
        vi.mocked(auth.readHostOwnership).mock.calls.length,
      ).toBeGreaterThan(readsBefore),
    );
    expect(screen.getByText("Giving this computer to Acme")).toBeTruthy();
    expect(
      screen
        .getByRole("combobox", { name: "Environment" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen.queryByText("Giving this computer to Acme was not finished."),
    ).toBeNull();
    expect(computer.started).toEqual([]);
  });
  async function openGive(): Promise<LiveComputer> {
    const computer = mountLiveWalk(movedPersonalStatus({}), false);
    const select = await screen.findByRole("combobox", { name: "Environment" });
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /^Acme/ }));
    expect(await screen.findByText("Use Mac mini for Acme?")).toBeTruthy();
    return computer;
  }

  it.each(["running", "retry"] as const)(
    "switches an open give dialog on a %s status alone",
    async (state) => {
      const computer = await openGive();
      await updateStatus(
        computer,
        movedPersonalStatus({ move: giveMove(state) }),
      );
      const dialog = await screen.findByTestId("give-under-way-dialog");
      expect(within(dialog).getByText("Giving Mac mini to Acme")).toBeTruthy();
      expect(
        within(dialog).getByRole("progressbar").getAttribute("aria-valuenow"),
      ).toBeNull();
      expect(
        within(dialog).getByText("Traycer restarts once on this computer."),
      ).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: "Close" }),
      ).toBeTruthy();
      expect(screen.queryByText("Use Mac mini for Acme?")).toBeNull();
      expect(computer.started).toEqual([]);
    },
  );

  it("closes the completed give with Done", async () => {
    const computer = await openGive();
    await updateStatus(
      computer,
      movedPersonalStatus({ move: giveMove("running") }),
    );
    await screen.findByTestId("give-under-way-dialog");
    computer.owner = TEAM_OWNER;
    await updateStatus(
      computer,
      movedPersonalStatus({ move: giveMove("done") }),
    );
    const title = await screen.findByText("Mac mini belongs to Acme");
    const dialog = title.closest('[role="dialog"]');
    if (dialog === null) throw new Error("Give dialog missing");
    expect(
      within(dialog).getByRole("progressbar").getAttribute("aria-valuenow"),
    ).toBe("100");
    expect(
      within(dialog).getByText(
        "Any Admin or Editor of the team can claim it as their own.",
      ),
    ).toBeTruthy();
    expect(within(dialog).getByText("This closes by itself.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(screen.queryByTestId("give-under-way-dialog")).toBeNull();
    expect(computer.started).toEqual([]);
  });
  it("closes the completed give after four seconds", async () => {
    const computer = await openGive();
    await updateStatus(
      computer,
      movedPersonalStatus({ move: giveMove("running") }),
    );
    await screen.findByTestId("give-under-way-dialog");
    const auth = teamHostBoundary.auth;
    if (auth === null) throw new Error("The team auth fixture is unavailable");
    vi.useFakeTimers();
    try {
      computer.owner = TEAM_OWNER;
      computer.status = movedPersonalStatus({ move: giveMove("done") });
      await act(async () => {
        await computer.queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(HOST_ID, "environment.status"),
        });
        await computer.queryClient.invalidateQueries({
          queryKey: authQueryKeys.hostOwnership(auth, "user-me", HOST_ID),
        });
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByText("Mac mini belongs to Acme")).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3998);
      });
      expect(screen.getByTestId("give-under-way-dialog")).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.queryByTestId("give-under-way-dialog")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["needs_person", "cleared"] as const)(
    "returns to the give dialog when %s ends it",
    async (ending) => {
      const computer = await openGive();
      await updateStatus(
        computer,
        movedPersonalStatus({ move: giveMove("running") }),
      );
      await screen.findByTestId("give-under-way-dialog");
      await updateStatus(
        computer,
        movedPersonalStatus({
          move: ending === "cleared" ? null : giveMove("needs_person"),
        }),
      );
      expect(await screen.findByText("Use Mac mini for Acme?")).toBeTruthy();
      expect(await screen.findByTestId("team-give-not-finished")).toBeTruthy();
      await waitFor(() =>
        expect(
          screen
            .getByRole("button", { name: "Confirm at this computer" })
            .hasAttribute("disabled"),
        ).toBe(false),
      );
      expect(computer.started).toEqual([]);
    },
  );

  it.each(["given", "unfinished"] as const)(
    "closing a running give does not stop it and reports %s appropriately",
    async (ending) => {
      const error = vi.spyOn(toast, "error");
      const success = vi.spyOn(toast, "success");
      const computer = await openGive();
      await updateStatus(
        computer,
        movedPersonalStatus({ move: giveMove("running") }),
      );
      const dialog = await screen.findByTestId("give-under-way-dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
      if (ending === "given") computer.owner = TEAM_OWNER;
      await updateStatus(
        computer,
        movedPersonalStatus({
          move:
            ending === "given" ? giveMove("done") : giveMove("needs_person"),
        }),
      );
      if (ending === "given") {
        await screen.findByText(GIVE_LINE);
        expect(error).not.toHaveBeenCalled();
      } else {
        await waitFor(() =>
          expect(error).toHaveBeenCalledExactlyOnceWith(
            "Giving this computer to Acme was not finished.",
          ),
        );
      }
      expect(success).not.toHaveBeenCalled();
      expect(
        computer.messenger.calls.some(
          (call) => call.method === "environment.move.stop",
        ),
      ).toBe(false);
      expect(computer.started).toEqual([]);
    },
  );
  it.each(["needs_person", "owner"] as const)(
    "forgets an unfinished %s give when a Personal move replaces it",
    async (ending) => {
      const computer = mountLiveWalk(
        movedPersonalStatus({ move: giveMove("running") }),
        false,
      );
      await screen.findByText("Giving this computer to Acme");
      await updateStatus(
        computer,
        movedPersonalStatus({
          move: ending === "owner" ? null : giveMove("needs_person"),
        }),
      );
      await screen.findByText("Giving this computer to Acme was not finished.");
      const move = {
        state: "running" as const,
        attemptId: "personal-attempt",
        acceptanceId: "personal-acceptance",
        target: { kind: "personal" as const },
      };
      await updateStatus(computer, movedPersonalStatus({ move }));
      expect(
        screen.queryByText("Giving this computer to Acme was not finished."),
      ).toBeNull();
      await updateStatus(computer, movedPersonalStatus({ move: null }));
      expect(
        screen.queryByText("Giving this computer to Acme was not finished."),
      ).toBeNull();
      expect(computer.started).toEqual([]);
    },
  );

  it("forgets an unfinished give when the computer changes hands", async () => {
    const computer = mountLiveWalk(
      movedPersonalStatus({ move: giveMove("needs_person") }),
      false,
    );
    await screen.findByText("Giving this computer to Acme was not finished.");
    computer.owner = TEAM_OWNER;
    const auth = teamHostBoundary.auth;
    if (auth === null) throw new Error("The team auth fixture is unavailable");
    await act(async () => {
      await computer.queryClient.invalidateQueries({
        queryKey: authQueryKeys.hostOwnership(auth, "user-me", HOST_ID),
      });
    });
    expect(
      await screen.findByText("This computer belongs to Acme."),
    ).toBeTruthy();
    expect(
      screen.queryByText("Giving this computer to Acme was not finished."),
    ).toBeNull();
  });

  it("holds the card without a give line until the team is listed", async () => {
    includeListedTeam = false;
    const computer = mountLiveWalk(
      movedPersonalStatus({ move: giveMove("running") }),
      false,
    );
    const select = await screen.findByRole("combobox", { name: "Environment" });
    await waitFor(() => expect(select.hasAttribute("disabled")).toBe(true));
    expect(screen.getAllByText("Runs Personal").length).toBeGreaterThan(0);
    expect(screen.queryByText("Giving this computer to Acme")).toBeNull();
    expect(computer.started).toEqual([]);
  });
});

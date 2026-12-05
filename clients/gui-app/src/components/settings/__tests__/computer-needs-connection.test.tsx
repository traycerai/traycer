import {
  emptyHostDirectory,
  type EmptyHostDirectory,
} from "@/lib/host/__tests__/empty-host-directory-fixture";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { Toaster, toast } from "sonner";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { RpcErrorCode } from "@traycer/protocol/framework/index";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentMovePlanResponseV20,
  EnvironmentMoveStageResponse,
} from "@traycer/protocol/host/environment/move-contracts";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { fakeEnvironmentCloud } from "@/components/settings/host-scope/__tests__/host-access-test-support";
import type { HostsRunningConfiguration } from "@/components/settings/environment/hosts-running-configuration-model";
import { MoveProgressDialog } from "@/components/settings/move/move-progress-dialog";
import { StopSharingSession } from "@/components/settings/move/stop-sharing-session";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { MoveSheet } from "@/components/settings/move-sheet";
import { MOVE_DISCLOSURE_VERSION } from "@/components/settings/move-sheet-model";
import { TeamGiveDialog } from "@/components/settings/panels/team-give-dialog";
import {
  GIVE_ACCEPTANCE_ID,
  GIVE_ATTEMPT_ID,
  GIVE_PLAN,
  GIVE_PLAN_HASH,
  GIVE_TARGET,
  GIVE_TEAM_ID,
  giveMoveStatus,
  giveStageFixture,
} from "@/components/settings/panels/__tests__/team-give-test-support";
import {
  GIVE_NEEDS_CONNECTION,
  MOVE_NEEDS_CONNECTION,
  STOP_NEEDS_CONNECTION,
} from "@/lib/environment/computer-needs-connection";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";

const HOST_ID = "8f0c2a4e-5b1d-4c3e-9a7f-1e2d3c4b5a60";
const ENVIRONMENT_ID = "env-personal";
const PERSONAL_DIRECTORY: EnvironmentDirectoryResult = {
  kind: "ok",
  list: {
    environments: [
      {
        environmentId: ENVIRONMENT_ID,
        ownerKind: "user",
        ownerId: "user-me",
        roomId: "room-personal",
        label: "Personal",
      },
    ],
  },
};
const TEAM: EnvironmentDescriptorV11 = {
  environmentId: "env-team",
  ownerKind: "organization",
  ownerId: GIVE_TEAM_ID,
  roomId: "room-team",
  label: "Acme",
  effectiveRole: "admin",
  kind: "team",
  hostCount: 1,
  providerHandle: "handle-a",
};

const fixtureMock = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    binding: {
      auth: unknown;
      directory: EmptyHostDirectory;
    } | null;
  } => ({
    client: null,
    binding: null,
  }),
);
// The Move dialog reads the computer through Settings' host model: the account
// lists it, reachable.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({
    hosts: [
      hostScopeOptionFixture({
        hostId: "8f0c2a4e-5b1d-4c3e-9a7f-1e2d3c4b5a60",
        name: "Old laptop",
      }),
    ],
    activeHostId: "8f0c2a4e-5b1d-4c3e-9a7f-1e2d3c4b5a60",
  });
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (entry: unknown) =>
    entry === null ? null : fixtureMock.client,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => fixtureMock.client,
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => fixtureMock.binding,
    useHostClient: () => fixtureMock.client,
  };
});
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: (): HostsRunningConfiguration => ({
      hosts: [],
      state: "ready",
      thisComputerUnread: false,
      readFailed: false,
      collisions: [],
      hiddenRunning: false,
      retry: () => undefined,
    }),
  }),
);

function hostFailure(code: RpcErrorCode, message: string): HostRpcError {
  return new HostRpcError({
    code,
    message,
    requestId: "needs-connection",
    method: "environment.move.stage",
    fatalDetails: null,
  });
}

const UNREACHABLE = hostFailure(
  "E_CLOUD_UNREACHABLE",
  "This computer could not reach Traycer.",
);
const REFUSED = hostFailure(
  "RPC_ERROR",
  "Couldn't prepare the move. Try again.",
);
const STOP_REFUSED = hostFailure("RPC_ERROR", "Couldn't stop. Try again.");
const PREVIEW_REFUSED = hostFailure("RPC_ERROR", "Couldn't read. Try again.");

/** What the computer answers each call; a row changes it between presses. */
interface Failures {
  stage: HostRpcError | null;
  start: HostRpcError | null;
  stop: HostRpcError | null;
  stopPreview: HostRpcError | null;
}

const MOVE_PLAN: EnvironmentMovePlanResponseV20 = {
  ...GIVE_PLAN,
  disclosureVersion: MOVE_DISCLOSURE_VERSION,
};

const PERSONAL_STAGE: EnvironmentMoveStageResponse = {
  evidence: {
    attemptId: GIVE_ATTEMPT_ID,
    planHash: GIVE_PLAN_HASH,
    planRevision: 1,
    hostVersion: "1.5.0",
    itemCount: 0,
    keyChoices: [],
    sourceHostId: HOST_ID,
    sharingGeneration: 1,
    targetKind: "personal",
    environmentId: ENVIRONMENT_ID,
    disclosureVersion: MOVE_DISCLOSURE_VERSION,
  },
  authorization: { manifestHash: "c".repeat(64) },
};

const TEAM_STAGE = giveStageFixture({
  hostId: HOST_ID,
  environmentId: TEAM.environmentId,
  teamId: GIVE_TEAM_ID,
});

interface Computer {
  readonly failures: Failures;
  /** The host methods the computer was asked to change something with, in order. */
  readonly asked: string[];
  readonly acceptances: () => number;
}

/** A computer with its host client and the cloud the app posts acceptances to. */
function connectComputer(initial: Partial<Failures>): Computer {
  const failures: Failures = {
    stage: null,
    start: null,
    stop: null,
    stopPreview: null,
    ...initial,
  };
  const asked: string[] = [];
  const answer = (method: string, failure: HostRpcError | null): void => {
    asked.push(method);
    if (failure !== null) throw failure;
  };
  const { client } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "environment.move.plan": (request) =>
        request.target.kind === "team" ? GIVE_PLAN : MOVE_PLAN,
      "environment.move.stage": (request) => {
        answer("environment.move.stage", failures.stage);
        return request.target.kind === "team" ? TEAM_STAGE : PERSONAL_STAGE;
      },
      "environment.move.start": () => {
        answer("environment.move.start", failures.start);
        return {
          state: "running",
          attemptId: GIVE_ATTEMPT_ID,
          acceptanceId: GIVE_ACCEPTANCE_ID,
        };
      },
      "environment.move.stopPreview": () => {
        answer("environment.move.stopPreview", failures.stopPreview);
        return { managed: [], needsChoice: [] };
      },
      "environment.move.stop": () => {
        answer("environment.move.stop", failures.stop);
        return { outcome: "stopped", profileResults: null };
      },
      "environment.status": () =>
        giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET),
    },
  });
  const authn = fakeEnvironmentCloud((request) => {
    const path = new URL(request.url).pathname;
    if (/\/environments\/[^/]+\/hosts$/.test(path))
      return { status: 200, body: { hosts: [{ purgePending: false }] } };
    if (path.endsWith("/profile-records")) return { status: 404, body: {} };
    if (path.endsWith("/move-acceptances"))
      return { status: 201, body: { acceptanceId: GIVE_ACCEPTANCE_ID } };
    throw new Error(
      `Unexpected environment request: ${request.method} ${path}`,
    );
  });
  fixtureMock.client = client;
  fixtureMock.binding = {
    auth: {
      environmentCloud: () => authn.cloud,
      listEnvironments: () => Promise.resolve(PERSONAL_DIRECTORY),
      currentAuthEra: () => ({ identity: "user-me", credentialGeneration: 1 }),
    },
    directory: emptyHostDirectory(),
  };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "user" },
    shareableTeams: [],
  });
  recordNegotiatedHostManifest(HOST_ID, {
    "environment.move.plan": { major: 2, minor: 0 },
    "environment.move.stage": { major: 1, minor: 0 },
    "environment.move.start": { major: 1, minor: 0 },
    "environment.move.stopPreview": { major: 1, minor: 3 },
    "environment.move.stop": { major: 1, minor: 2 },
    "environment.status": { major: 1, minor: 3 },
  });
  return {
    failures,
    asked,
    acceptances: () =>
      authn.requests.filter((request) =>
        request.url.endsWith("/move-acceptances"),
      ).length,
  };
}

function Screen(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false, gcTime: 0 },
            mutations: { retry: false },
          },
        })
      }
    >
      <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
        {props.children}
        <Toaster />
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

function StopSession(props: {
  readonly client: HostClient<HostRpcRegistry>;
}): ReactNode {
  const [open, setOpen] = useState(true);
  return (
    <StopSharingSession
      client={props.client}
      hostId={HOST_ID}
      hostName="Old laptop"
      open={open}
      onOpenChange={setOpen}
    />
  );
}

/** What a person does on one surface, and what they see on it. */
interface Surface {
  readonly pressButton: () => HTMLElement;
  /** Whether a failed press is told as a toast, rather than inline. */
  readonly toasts: boolean;
  readonly failureLine: (text: string) => Promise<void>;
  /** Waits for the press to go through; the surface is then done with it. */
  readonly endsAfterPress: () => Promise<void>;
  /** Waits for a failed press to leave the surface as it was, ready to press again. */
  readonly staysAfterPress: () => Promise<void>;
}

function connectedClient(): HostClient<HostRpcRegistry> {
  if (fixtureMock.client === null) throw new Error("no computer is connected");
  return fixtureMock.client;
}

async function openMove(): Promise<Surface> {
  render(
    <Screen>
      <MoveSheet />
      <MoveProgressDialog />
    </Screen>,
  );
  act(() => {
    useMoveSheetStore
      .getState()
      .openSheet({ hostId: HOST_ID, hostName: "Old laptop" });
  });
  const accept = (): HTMLElement => screen.getByTestId("move-sheet-accept");
  await waitFor(() => expect(accept().hasAttribute("disabled")).toBe(false));
  return {
    toasts: true,
    pressButton: accept,
    failureLine: async (text) => {
      await screen.findByText(text);
    },
    endsAfterPress: async () => {
      await screen.findByTestId("move-progress-dialog");
      await waitFor(() =>
        expect(screen.queryByTestId("move-sheet-accept")).toBeNull(),
      );
    },
    staysAfterPress: async () => {
      await waitFor(() =>
        expect(accept().hasAttribute("disabled")).toBe(false),
      );
      expect(screen.queryByTestId("move-progress-dialog")).toBeNull();
    },
  };
}

async function openGive(onStarted: Mock<() => void>): Promise<Surface> {
  render(
    <Screen>
      <TeamGiveDialog
        client={connectedClient()}
        hostId={HOST_ID}
        hostName="Old laptop"
        currentEnvironmentId={null}
        team={TEAM}
        giveUnderWay={null}
        openedUnfinished={false}
        onClose={() => undefined}
        onGiveMet={() => undefined}
        onSent={(_team, answer) => {
          void answer.then((result) => {
            if (result.kind === "started") onStarted();
          });
          return () => undefined;
        }}
        onGiven={() => undefined}
      />
    </Screen>,
  );
  const confirm = (): HTMLElement =>
    screen.getByRole("button", { name: "Confirm at this computer" });
  await waitFor(() => expect(confirm().hasAttribute("disabled")).toBe(false));
  let started = 0;
  return {
    toasts: false,
    pressButton: confirm,
    failureLine: async (text) => {
      expect((await screen.findByRole("alert")).textContent).toBe(text);
    },
    endsAfterPress: async () => {
      started += 1;
      await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(started));
      expect(screen.queryByRole("alert")).toBeNull();
    },
    staysAfterPress: async () => {
      await waitFor(() =>
        expect(confirm().hasAttribute("disabled")).toBe(false),
      );
      expect(onStarted).toHaveBeenCalledTimes(started);
    },
  };
}

async function openStop(): Promise<Surface> {
  render(
    <Screen>
      <StopSession client={connectedClient()} />
    </Screen>,
  );
  const stopButton = (): HTMLElement =>
    screen.getByTestId("stop-sharing-confirm");
  await screen.findByTestId("stop-sharing-sheet");
  return {
    toasts: true,
    pressButton: stopButton,
    failureLine: async (text) => {
      await screen.findByText(text);
    },
    endsAfterPress: async () => {
      await waitFor(() =>
        expect(screen.queryByTestId("stop-sharing-sheet")).toBeNull(),
      );
    },
    staysAfterPress: async () => {
      await waitFor(() =>
        expect(stopButton().hasAttribute("disabled")).toBe(false),
      );
    },
  };
}

interface Press {
  /** What the computer answers from this press on; null leaves it as it was. */
  readonly computer: Partial<Failures> | null;
  /** The failure the person is told, or null when the press goes through. */
  readonly tells: string | null;
  /** A line that must not appear beside the failure: what a different answer would have said. */
  readonly notTold: string | null;
  /** Every host change asked so far, in order. */
  readonly asked: readonly string[];
  /** Acceptances posted to the cloud so far. */
  readonly acceptances: number;
}

interface Row {
  readonly title: string;
  readonly surface: "move" | "give" | "stop";
  readonly computer: Partial<Failures>;
  /** The Stop preview line shown before any press. */
  readonly preview: {
    readonly testId: string;
    readonly text: string;
    readonly absentTestId: string;
  } | null;
  readonly presses: readonly Press[];
}

const STAGE = "environment.move.stage";
const START = "environment.move.start";
const STOP = "environment.move.stop";
const PREVIEW = "environment.move.stopPreview";
const MOVE_FALLBACK = "Couldn't start the move.";
const STOP_FALLBACK = "Couldn't stop using Personal on this computer.";

const ROWS: readonly Row[] = [
  {
    title:
      "Move, unreachable before the press: nothing posted, nothing started",
    surface: "move",
    computer: { stage: UNREACHABLE },
    preview: null,
    presses: [
      {
        computer: null,
        tells: MOVE_NEEDS_CONNECTION,
        notTold: MOVE_FALLBACK,
        asked: [STAGE],
        acceptances: 0,
      },
    ],
  },
  {
    title: "Move, reachable again: a second press starts the move",
    surface: "move",
    computer: { stage: UNREACHABLE },
    preview: null,
    presses: [
      {
        computer: null,
        tells: MOVE_NEEDS_CONNECTION,
        notTold: MOVE_FALLBACK,
        asked: [STAGE],
        acceptances: 0,
      },
      {
        computer: { stage: null },
        tells: null,
        notTold: null,
        asked: [STAGE, STAGE, START],
        acceptances: 1,
      },
    ],
  },
  {
    title:
      "Move, a start answering the code after the acceptance: the usual line",
    surface: "move",
    computer: { start: UNREACHABLE },
    preview: null,
    presses: [
      {
        computer: null,
        tells: MOVE_FALLBACK,
        notTold: MOVE_NEEDS_CONNECTION,
        asked: [STAGE, START],
        acceptances: 1,
      },
    ],
  },
  {
    title: "Move, a different failure: the usual line",
    surface: "move",
    computer: { stage: REFUSED },
    preview: null,
    presses: [
      {
        computer: null,
        tells: MOVE_FALLBACK,
        notTold: MOVE_NEEDS_CONNECTION,
        asked: [STAGE],
        acceptances: 0,
      },
    ],
  },
  {
    title:
      "Give, unreachable before the press: nothing posted, nothing started",
    surface: "give",
    computer: { stage: UNREACHABLE },
    preview: null,
    presses: [
      {
        computer: null,
        tells: GIVE_NEEDS_CONNECTION,
        notTold: null,
        asked: [STAGE],
        acceptances: 0,
      },
    ],
  },
  {
    title: "Give, reachable again: a second press starts",
    surface: "give",
    computer: { stage: UNREACHABLE },
    preview: null,
    presses: [
      {
        computer: null,
        tells: GIVE_NEEDS_CONNECTION,
        notTold: null,
        asked: [STAGE],
        acceptances: 0,
      },
      {
        computer: { stage: null },
        tells: null,
        notTold: null,
        asked: [STAGE, STAGE, START],
        acceptances: 1,
      },
    ],
  },
  {
    title:
      "Give, a start answering the code after the acceptance: the host's own line",
    surface: "give",
    computer: { start: UNREACHABLE },
    preview: null,
    presses: [
      {
        computer: null,
        tells: UNREACHABLE.message,
        notTold: GIVE_NEEDS_CONNECTION,
        asked: [STAGE, START],
        acceptances: 1,
      },
    ],
  },
  {
    title: "Give, a different failure: the host's own line",
    surface: "give",
    computer: { stage: REFUSED },
    preview: null,
    presses: [
      {
        computer: null,
        tells: REFUSED.message,
        notTold: GIVE_NEEDS_CONNECTION,
        asked: [STAGE],
        acceptances: 0,
      },
    ],
  },
  {
    title: "Stop, unreachable: told to connect, and the sheet stays",
    surface: "stop",
    computer: { stop: UNREACHABLE },
    preview: null,
    presses: [
      {
        computer: null,
        tells: STOP_NEEDS_CONNECTION,
        notTold: STOP_FALLBACK,
        asked: [PREVIEW, STOP],
        acceptances: 0,
      },
    ],
  },
  {
    title: "Stop, reachable again: a second press stops",
    surface: "stop",
    computer: { stop: UNREACHABLE },
    preview: null,
    presses: [
      {
        computer: null,
        tells: STOP_NEEDS_CONNECTION,
        notTold: STOP_FALLBACK,
        asked: [PREVIEW, STOP],
        acceptances: 0,
      },
      {
        computer: { stop: null },
        tells: null,
        notTold: null,
        asked: [PREVIEW, STOP, STOP],
        acceptances: 0,
      },
    ],
  },
  {
    title: "Stop, a different failure: the usual line",
    surface: "stop",
    computer: { stop: STOP_REFUSED },
    preview: null,
    presses: [
      {
        computer: null,
        tells: STOP_FALLBACK,
        notTold: STOP_NEEDS_CONNECTION,
        asked: [PREVIEW, STOP],
        acceptances: 0,
      },
    ],
  },
  {
    title: "Stop preview, unreachable: told to connect, and Stop is held",
    surface: "stop",
    computer: { stopPreview: UNREACHABLE },
    preview: {
      testId: "stop-sharing-preview-needs-connection",
      text: STOP_NEEDS_CONNECTION,
      absentTestId: "stop-sharing-preview-failed",
    },
    presses: [],
  },
  {
    title:
      "Stop preview, a different failure: the usual line, and Stop is held",
    surface: "stop",
    computer: { stopPreview: PREVIEW_REFUSED },
    preview: {
      testId: "stop-sharing-preview-failed",
      text: "Couldn't load what Personal manages here.",
      absentTestId: "stop-sharing-preview-needs-connection",
    },
    presses: [],
  },
];

beforeEach(() => {
  useMoveSheetStore.setState({ target: null });
  useMoveProgressDialogStore.setState({ target: null });
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  resetNegotiatedManifests();
  fixtureMock.client = null;
  fixtureMock.binding = null;
  useAuthStore.getState().setSignedOut();
});

describe("a computer that cannot reach Traycer", () => {
  it.each(ROWS.map((row) => [row.title, row] as const))(
    "%s",
    async (_title, row) => {
      const computer = connectComputer(row.computer);
      const onStarted = vi.fn<() => void>();
      let surface: Surface;
      switch (row.surface) {
        case "move":
          surface = await openMove();
          break;
        case "give":
          surface = await openGive(onStarted);
          break;
        case "stop":
          surface = await openStop();
          break;
      }

      if (row.preview !== null) {
        const line = await screen.findByTestId(row.preview.testId);
        expect(line.textContent).toBe(row.preview.text);
        expect(screen.queryByTestId(row.preview.absentTestId)).toBeNull();
        expect(
          screen.getByTestId("stop-sharing-confirm").hasAttribute("disabled"),
        ).toBe(true);
        expect(toast.getToasts()).toEqual([]);
      }

      for (const press of row.presses) {
        if (row.surface === "stop")
          await waitFor(() =>
            expect(surface.pressButton().hasAttribute("disabled")).toBe(false),
          );
        if (press.computer !== null)
          Object.assign(computer.failures, press.computer);
        act(() => {
          toast.dismiss();
        });
        fireEvent.click(surface.pressButton());

        if (press.tells !== null) {
          await surface.failureLine(press.tells);
          await surface.staysAfterPress();
          expect(toast.getToasts()).toHaveLength(surface.toasts ? 1 : 0);
          if (press.notTold !== null)
            expect(screen.queryByText(press.notTold)).toBeNull();
        } else {
          await surface.endsAfterPress();
          expect(toast.getToasts()).toEqual([]);
        }
        expect(computer.asked).toEqual(press.asked);
        expect(computer.acceptances()).toBe(press.acceptances);
      }
    },
  );
});

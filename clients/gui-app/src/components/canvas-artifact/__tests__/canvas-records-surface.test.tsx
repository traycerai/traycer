import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  createReleasedHostMemory,
  opensReleasedWay,
} from "@traycer-clients/shared/host-transport/released-sign-on";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import {
  RemoteSession,
  type RemoteReleasedSignOn,
} from "@traycer-clients/shared/host-transport/remote/remote-session";
import { defineVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import { defineVersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  CANVAS_SUBSCRIBE_METHOD,
  canvasSubscribeV10,
} from "@traycer/protocol/host/epic/canvas-subscribe";
import type { AttachGrantProvision } from "@traycer/protocol/host-transport/remote/grant";
import type { StreamCloseReason } from "@traycer/protocol/host-transport/stream-session";
import type { IncompatibilityUpgradeGuidance } from "@traycer/protocol/framework/ws-protocol";
import {
  canvasSnapshot,
  createCanvasStreamClient,
} from "./canvas-records-test-support";
import { canvasTask } from "./canvas-task-test-support";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import type { CanvasLayoutStorePort } from "../canvas-layout-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { AuthService } from "@/lib/auth/auth-service";
import { createStreamAuthRevalidator } from "@/lib/auth/stream-auth-revalidator";

const mockYjsLeaseCalls = { fragment: 0, awareness: 0 };
vi.mock("@/lib/registries/epic-session-registry", async (original) => ({
  ...(await original<
    typeof import("@/lib/registries/epic-session-registry")
  >()),
  ...(await import("./canvas-task-test-support")).canvasTaskRegistry,
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => canvasTask.peer?.hostId ?? null,
}));

vi.mock("@/lib/epic-selectors", () => ({
  useEpicArtifactFragment: () => {
    mockYjsLeaseCalls.fragment += 1;
    return null;
  },
  useEpicArtifactBodyAwareness: () => {
    mockYjsLeaseCalls.awareness += 1;
    return null;
  },
}));

vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: (
    selector: (state: {
      artifacts: {
        readonly byId: Record<string, ArtifactProjection>;
        readonly allIds: readonly string[];
      };
    }) => unknown,
  ) => selector({ artifacts: { byId: {}, allIds: [] } }),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));

vi.mock("../canvas-artifact-editor", () => ({
  CanvasArtifactEditor: (props: { readonly store: CanvasLayoutStorePort }) => {
    const { layout } = useCanvasLayoutState(props.store);
    return (
      <div data-testid="mock-canvas-editor">
        {[
          layout.title,
          layout.pages[0]?.name,
          Object.keys(layout.boards)[0],
          Object.values(layout.notes)[0]?.text,
        ].join("|")}
      </div>
    );
  },
}));

// This suite exercises the canvas records/legacy switch in isolation.
vi.mock("@/lib/artifacts/use-stable-outside-reference-resolver", () => ({
  useStableOutsideReferenceResolver: () => () => null,
}));

import { CanvasArtifactSurface } from "../canvas-artifact-surface";
import { useCanvasLayoutState } from "../use-canvas-layout";

const ARTIFACT: ArtifactProjection = {
  id: "art-1",
  kind: "canvas",
  title: "Canvas",
  folderName: "art-1",
  parentId: null,
  artifactRoomId: null,
  createdAt: 0,
  updatedAt: 0,
  status: null,
  createdManually: true,
};

function fatalClose(
  code: string,
  guidance: IncompatibilityUpgradeGuidance | null,
  signInVerdict: { readonly signIn: string } | null,
  doorReason: string | undefined,
): StreamCloseReason {
  return {
    kind: "fatalError",
    details: {
      code,
      reason: "The canvas stream was refused.",
      incompatibleMethods: null,
      upgradeGuidance: guidance,
      doorReason,
    },
    signInVerdict,
  };
}

function mountSurface() {
  return render(
    <CanvasArtifactSurface
      epicId="epic-task"
      artifactId="art-1"
      artifact={ARTIFACT}
    />,
  );
}

/** A canvas on a task that `hostId` serves. */
function mountServedBy(hostId: string) {
  const stream = createCanvasStreamClient(1);
  canvasTask.serve({ hostId, client: stream.client });
  mountSurface();
  return stream;
}

beforeEach(() => canvasTask.reset());
afterEach(() => {
  cleanup();
  mockYjsLeaseCalls.fragment = 0;
  mockYjsLeaseCalls.awareness = 0;
});

describe("CanvasArtifactSurface task stream", () => {
  it("opens the task and artifact on the peer serving the task and renders the first board and note snapshot", () => {
    const { sessions } = mountServedBy("host-task");

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      method: "canvas.subscribe",
      params: {
        epicId: "epic-task",
        artifactId: "art-1",
        seenPosition: 0,
        restoreEpoch: null,
      },
    });
    expect(screen.getByText("Opening canvas…")).toBeTruthy();

    act(() => sessions[0].emit(canvasSnapshot("Project flow", false)));

    expect(screen.getByTestId("mock-canvas-editor").textContent).toBe(
      "Project flow|Flow|boards/overview.html|Keep the first step simple",
    );
    expect(mockYjsLeaseCalls).toEqual({ fragment: 0, awareness: 0 });
  });

  it("waits while no peer serves the task, then opens on the one that does", () => {
    mountSurface();
    expect(screen.getByText("Opening canvas…")).toBeTruthy();

    const { client, sessions } = createCanvasStreamClient(1);
    act(() => canvasTask.serve({ hostId: POOL_HOST_ID, client }));
    expect(sessions).toHaveLength(1);
    act(() => sessions[0].emit(canvasSnapshot("From the cloud", false)));
    expect(screen.getByTestId("mock-canvas-editor").textContent).toContain(
      "From the cloud",
    );
  });

  it.each([false, true])(
    "offers Retry when the stream closes before its first snapshot (connecting first: %s), then ignores late frames from the old session",
    (connectingFirst) => {
      const { sessions } = mountServedBy("host-task");
      expect(sessions).toHaveLength(1);
      if (connectingFirst) {
        act(() => sessions[0].transition("connecting", null, null));
      }
      act(() => sessions[0].transition("closed", null, null));

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(sessions).toHaveLength(2);
      expect(sessions[0].closed).toBe(true);
      expect(sessions[1].params).toMatchObject({
        epicId: "epic-task",
        artifactId: "art-1",
      });

      act(() => sessions[0].emit(canvasSnapshot("Late old snapshot", false)));
      expect(screen.queryByTestId("mock-canvas-editor")).toBeNull();
      expect(screen.getByRole("status").textContent).toContain(
        "Opening canvas",
      );

      act(() => sessions[1].emit(canvasSnapshot("Fresh canvas", false)));
      expect(screen.getByTestId("mock-canvas-editor").textContent).toContain(
        "Fresh canvas|Flow|boards/overview.html|Keep the first step simple",
      );
    },
  );

  it("keeps showing the canvas while no peer serves the task, and follows the next one", () => {
    const computer = mountServedBy("host-task");
    act(() =>
      computer.sessions[0].emit(canvasSnapshot("On the computer", false)),
    );

    act(() => canvasTask.serve(null));
    expect(computer.sessions[0].closed).toBe(true);
    expect(screen.getByTestId("mock-canvas-editor").textContent).toContain(
      "On the computer",
    );

    const cloud = createCanvasStreamClient(1);
    act(() => canvasTask.serve({ hostId: POOL_HOST_ID, client: cloud.client }));
    expect(cloud.sessions[0].params).toMatchObject({ seenPosition: 10 });
    act(() => {
      computer.sessions[0].emit(canvasSnapshot("Late old snapshot", false));
      cloud.sessions[0].emit(canvasSnapshot("On the cloud", false));
    });
    expect(screen.getByTestId("mock-canvas-editor").textContent).toContain(
      "On the cloud|Flow|boards/overview.html|Keep the first step simple",
    );
    expect(mockYjsLeaseCalls).toEqual({ fragment: 0, awareness: 0 });
  });

  it("says that the cloud cannot show the canvas yet when the pool is the outdated peer", () => {
    const { sessions } = mountServedBy(POOL_HOST_ID);
    act(() =>
      sessions[0].transition(
        "closed",
        null,
        fatalClose(
          "INCOMPATIBLE",
          { hostShouldUpgrade: true, clientShouldUpgrade: false },
          null,
          undefined,
        ),
      ),
    );
    expect(screen.getByRole("alert").textContent).toBe(
      "This canvas isn’t available in the cloud yet.",
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it.each([
    {
      label: "host update",
      reason: fatalClose(
        "INCOMPATIBLE",
        { hostShouldUpgrade: true, clientShouldUpgrade: false },
        null,
        undefined,
      ),
      expected: "Host update needed",
      replay: true,
    },
    {
      label: "app update",
      reason: fatalClose(
        "INCOMPATIBLE",
        { hostShouldUpgrade: false, clientShouldUpgrade: true },
        null,
        undefined,
      ),
      expected: "Your app is too old",
      replay: false,
    },
    {
      label: "sign in",
      reason: fatalClose(
        "UNAUTHORIZED",
        null,
        { signIn: "sign-in-1" },
        undefined,
      ),
      expected: "Sign in again to open this canvas.",
      replay: false,
    },
  ])(
    "shows the terminal $label reason without Retry, including a close replayed on status registration",
    ({ reason, expected, replay }) => {
      const { client, sessions, replayStatus } = createCanvasStreamClient(1);
      if (replay) replayStatus("closed", null, reason);
      canvasTask.serve({ hostId: "host-task", client });

      mountSurface();

      if (!replay) act(() => sessions[0].transition("closed", null, reason));
      expect(screen.getByRole("alert").textContent).toBe(expected);
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(sessions).toHaveLength(1);
    },
  );

  it.each([
    {
      label: "ambiguous unauthorized",
      reason: fatalClose("UNAUTHORIZED", null, null, undefined),
      expected:
        "Couldn’t verify access to this canvas. Check your sign-in and try again.",
      retry: true,
    },
    {
      label: "expired credential",
      reason: fatalClose("UNAUTHORIZED", null, null, "token_expired"),
      expected: "Sign in again to open this canvas.",
      retry: false,
    },
    {
      label: "revoked session",
      reason: fatalClose("UNAUTHORIZED", null, null, "session_revoked"),
      expected: "Sign in again to open this canvas.",
      retry: false,
    },
    {
      label: "removed member",
      reason: fatalClose("UNAUTHORIZED", null, null, "membership_removed"),
      expected: "You don’t have access to this canvas.",
      retry: false,
    },
    {
      label: "explicit forbidden",
      reason: fatalClose("FORBIDDEN", null, null, undefined),
      expected: "You don’t have access to this canvas.",
      retry: false,
    },
    {
      label: "lost access in the pool",
      reason: fatalClose("EPIC_ACCESS_DENIED", null, null, undefined),
      expected: "You don’t have access to this canvas.",
      retry: false,
    },
  ])(
    "shows $label guidance for a remote stream refusal",
    ({ reason, expected, retry }) => {
      const { sessions } = mountServedBy("host-task");
      act(() => sessions[0].transition("closed", null, reason));

      expect(screen.getByRole("alert").textContent).toBe(expected);
      expect(screen.queryByRole("button", { name: "Retry" }) !== null).toBe(
        retry,
      );
    },
  );

  it("offers Retry on a surviving canvas when GUI sign-in recovery rejects a bare authorization failure", async () => {
    const previous = useAuthStore.getState();
    const streamRegistry = defineVersionedStreamRpcRegistry({
      [CANVAS_SUBSCRIBE_METHOD]: {
        1: {
          latestMinor: 0,
          versions: { 0: { contract: canvasSubscribeV10 } },
        },
      },
    });
    const relay = new FakeRelayHost();
    relay.streamManifest = buildStreamManifest(
      streamRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    relay.decideOpen = () => ({
      kind: "fatal",
      details: {
        code: "UNAUTHORIZED",
        reason: "released-host-token-refusal",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    const authService = new AuthService({
      runnerHost: new MockRunnerHost({
        signInUrl:
          "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
        authnBaseUrl: "http://localhost:5005",
        localHost: null,
        hosts: [],
        workspaceFolderPickerPaths: undefined,
        hasLocalHost: undefined,
        traycerCli: undefined,
      }),
    });
    const revalidate = vi
      .spyOn(authService, "revalidateCurrentContext")
      .mockImplementation(() => {
        useAuthStore.setState({
          status: "signed-out",
          profile: null,
          contextMetadata: null,
        });
        return Promise.resolve({ kind: "rejected" as const });
      });
    const signIn = new MutableBearerLease(
      "canvas-test-sign-in",
      AUTHENTICATED_USER_FIXTURE_ID,
    );
    const releasedRow = {
      owner: { kind: "user" as const, id: AUTHENTICATED_USER_FIXTURE_ID },
      sandbox: null,
    };
    const releasedSignOn: RemoteReleasedSignOn = {
      signIn: () => signIn,
      recovery: createStreamAuthRevalidator(authService),
      hostTokenUnobtainable: () => false,
      ownerSignInEligible: () => false,
      heldTokenRefused: () => false,
      forgetHeldRefusal: () => undefined,
      mayPresentSignIn: () => true,
      hosts: createReleasedHostMemory(),
      opensReleasedWay: () =>
        opensReleasedWay(releasedRow, AUTHENTICATED_USER_FIXTURE_ID),
      confirmRow: null,
    };
    const grant: AttachGrantProvision = {
      kind: "ok",
      grant: { grant: "grant-jws", expiresInSeconds: 300 },
    };
    let nextRequestId = 0;
    const session = new RemoteSession({
      hostId: "host-canvas",
      showsNobodySignedIn: false,
      attachBaseUrl: "wss://relay.test/attach",
      hostStaticPublicKey: relay.hostStaticPublicKey,
      hostStaticPqPublicKey: null,
      grantProvider: () => Promise.resolve(grant),
      hostToken: () => "canvas-test-host-token",
      releasedSignOn,
      auth: null,
      door: null,
      clock: null,
      rpcRegistry: defineVersionedRpcRegistry({}),
      streamRegistry,
      webSocketFactory: relay.factory,
      requestId: () => `canvas-test-${(nextRequestId += 1)}`,
      evidence: NO_TRANSPORT_EVIDENCE,
      clientIdentity: TEST_CLIENT_IDENTITY,
      livenessProbe: null,
    });
    canvasTask.serve({ hostId: "host-canvas", client: session });

    try {
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: AUTHENTICATED_USER_FIXTURE_ID,
          userName: "Ada",
          email: "ada@example.com",
        },
      });
      const closed = new Promise<void>((resolve) => session.onClosed(resolve));
      mountSurface();
      await act(async () => {
        await closed;
      });
      expect(revalidate).toHaveBeenCalledOnce();
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(screen.getByRole("alert").textContent).toBe(
        "Couldn’t verify access to this canvas. Check your sign-in and try again.",
      );
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    } finally {
      cleanup();
      session.close();
      revalidate.mockRestore();
      authService.dispose();
      useAuthStore.setState(previous, true);
      resetNegotiatedManifests();
    }
  });

  it("keeps Retry for a recoverable stream close reason", () => {
    const { sessions } = mountServedBy("host-task");
    act(() =>
      sessions[0].transition(
        "closed",
        null,
        fatalClose("RPC_ERROR", null, null, undefined),
      ),
    );

    expect(screen.getByRole("alert").textContent).toBe(
      "Couldn’t open this canvas.",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("keeps the current snapshot and subscription through a held reconnect", () => {
    const { sessions } = mountServedBy("host-task");
    act(() => sessions[0].emit(canvasSnapshot("Project flow", false)));

    act(() => sessions[0].transition("reconnecting", "held", null));
    expect(sessions).toHaveLength(1);
    expect(sessions[0].closed).toBe(false);
    expect(screen.getByTestId("mock-canvas-editor").textContent).toContain(
      "Project flow|Flow|boards/overview.html|Keep the first step simple",
    );

    act(() => sessions[0].transition("open", "continued", null));

    expect(sessions).toHaveLength(1);
    expect(sessions[0].closed).toBe(false);
    expect(screen.getByTestId("mock-canvas-editor").textContent).toContain(
      "Project flow|Flow|boards/overview.html|Keep the first step simple",
    );
  });
});

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamCloseReason } from "@traycer/protocol/host-transport/stream-session";
import type { IncompatibilityUpgradeGuidance } from "@traycer/protocol/framework/ws-protocol";
import {
  canvasSnapshot,
  createCanvasStreamClient,
} from "./canvas-records-test-support";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import type { CanvasLayoutStorePort } from "../canvas-layout-store";
import type { CanvasStreamClient } from "../records-canvas-layout-store";

const mockYjsLeaseCalls = { fragment: 0, awareness: 0 };
const mockState: {
  binding: boolean;
  bindingHostIds: string[];
  streamClient: CanvasStreamClient | null;
} = {
  binding: true,
  bindingHostIds: [],
  streamClient: null,
};

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: (hostId: string | null) => {
    mockState.bindingHostIds.push(hostId ?? "missing");
    return !mockState.binding || mockState.streamClient === null
      ? null
      : {
          wsStreamClient: mockState.streamClient,
          hostId,
          retain: () => () => undefined,
        };
  },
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

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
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

vi.mock("@/stores/auth/auth-store", () => ({
  useAuthStore: (
    selector: (state: {
      profile: { userName: string; email: string };
    }) => unknown,
  ) => selector({ profile: { userName: "Ada", email: "ada@example.com" } }),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));

vi.mock("../canvas-artifact-editor", () => ({
  CanvasArtifactEditor: (props: { readonly store: CanvasLayoutStorePort }) => {
    const { layout } = props.store.getSnapshot();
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

import { CanvasArtifactSurface } from "../canvas-artifact-surface";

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

function surfaceTree(hostId: string) {
  return (
    <TabHostContext.Provider value={hostId}>
      <CanvasArtifactSurface
        epicId="epic-task"
        artifactId="art-1"
        artifact={ARTIFACT}
      />
    </TabHostContext.Provider>
  );
}

function mountSurface(hostId: string) {
  return render(surfaceTree(hostId));
}

afterEach(() => {
  cleanup();
  mockState.binding = true;
  mockState.bindingHostIds = [];
  mockState.streamClient = null;
  mockYjsLeaseCalls.fragment = 0;
  mockYjsLeaseCalls.awareness = 0;
});

describe("CanvasArtifactSurface task stream", () => {
  it("opens the task and artifact on the tab host and renders the first board and note snapshot", () => {
    const { client, sessions } = createCanvasStreamClient();
    mockState.streamClient = client;

    mountSurface("host-task");

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      method: "canvas.subscribe",
      params: { epicId: "epic-task", artifactId: "art-1" },
    });
    expect(mockState.bindingHostIds).toContain("host-task");
    expect(screen.getByText("Opening canvas…")).toBeTruthy();

    act(() => sessions[0].emit(canvasSnapshot("Project flow", false)));

    expect(screen.getByTestId("mock-canvas-editor").textContent).toBe(
      "Project flow|Flow|boards/overview.html|Keep the first step simple",
    );
    expect(mockYjsLeaseCalls).toEqual({ fragment: 0, awareness: 0 });
  });

  it("waits when the task host has no stream binding", () => {
    const { client, sessions } = createCanvasStreamClient();
    mockState.streamClient = client;
    mockState.binding = false;

    mountSurface("host-task");

    expect(mockState.bindingHostIds).toContain("host-task");
    expect(sessions).toHaveLength(0);
    expect(screen.getByText("Opening canvas…")).toBeTruthy();
  });

  it.each([false, true])(
    "offers Retry when the stream closes before its first snapshot (connecting first: %s), then ignores late frames from the old session",
    (connectingFirst) => {
      const { client, sessions } = createCanvasStreamClient();
      mockState.streamClient = client;

      mountSurface("host-task");
      expect(sessions).toHaveLength(1);
      if (connectingFirst) {
        act(() => sessions[0].transition("connecting", null, null));
      }
      act(() => sessions[0].transition("closed", null, null));

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(sessions).toHaveLength(2);
      expect(sessions[0].closed).toBe(true);
      expect(sessions[1].params).toEqual({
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

  it("disposes and replaces a subscription when the same stream client binding disappears and returns", () => {
    const { client, sessions } = createCanvasStreamClient();
    mockState.streamClient = client;

    const view = mountSurface("host-task");
    act(() => sessions[0].emit(canvasSnapshot("Before binding loss", false)));

    mockState.binding = false;
    view.rerender(surfaceTree("host-task"));

    expect(sessions[0].closed).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("Opening canvas");

    mockState.binding = true;
    view.rerender(surfaceTree("host-task"));

    expect(sessions).toHaveLength(2);
    act(() =>
      sessions[0].emit(canvasSnapshot("Late after binding loss", false)),
    );
    expect(screen.queryByText(/Late after binding loss/)).toBeNull();

    act(() => sessions[1].emit(canvasSnapshot("After binding returns", false)));
    expect(screen.getByTestId("mock-canvas-editor").textContent).toContain(
      "After binding returns|Flow|boards/overview.html|Keep the first step simple",
    );
    expect(mockYjsLeaseCalls).toEqual({ fragment: 0, awareness: 0 });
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
      const { client, sessions, replayStatus } = createCanvasStreamClient();
      mockState.streamClient = client;
      if (replay) replayStatus("closed", null, reason);

      mountSurface("host-task");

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
  ])(
    "shows $label guidance for a remote stream refusal",
    ({ reason, expected, retry }) => {
      const { client, sessions } = createCanvasStreamClient();
      mockState.streamClient = client;

      mountSurface("host-task");
      act(() => sessions[0].transition("closed", null, reason));

      expect(screen.getByRole("alert").textContent).toBe(expected);
      expect(screen.queryByRole("button", { name: "Retry" }) !== null).toBe(
        retry,
      );
    },
  );

  it("keeps Retry for a recoverable stream close reason", () => {
    const { client, sessions } = createCanvasStreamClient();
    mockState.streamClient = client;

    mountSurface("host-task");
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
    const { client, sessions } = createCanvasStreamClient();
    mockState.streamClient = client;

    mountSurface("host-task");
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

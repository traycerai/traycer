import { act, waitFor, type RenderResult } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { HostFleetEntry } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  __resetEpicSessionControllerForTests,
  getEpicSessionController,
} from "@/lib/registries/epic-session-controller";
import { openTestEpicTab } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import {
  assertTestFixture,
  FakePoolEndpoint,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
  type PoolEndpointSocket,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  installRealPoolEndpointEnvironment,
  POOL_TEST_USER_ID,
} from "@/lib/registries/test-support/real-pool-endpoint-environment";
import { useWaitRigHooks } from "@/lib/registries/test-support/epic-session-wait-rig";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { EpicSessionPresentationState } from "@/lib/registries/epic-session-registry";
import { renderSessionSurface } from "./epic-shell-typing-render";

export const COMPUTER_COPY = "Opens when its computer is back.";

export interface TaskIds {
  readonly epicId: string;
  readonly tabId: string;
}

export const FIRST_TASK: TaskIds = {
  epicId: "epic-cloud-refusal",
  tabId: "tab-cloud-refusal",
};

export const SECOND_TASK: TaskIds = {
  epicId: "epic-cloud-refusal-second",
  tabId: "tab-cloud-refusal-second",
};

export interface FleetOptions {
  readonly computers: readonly HostFleetEntry[];
}

export const NO_COMPUTERS: FleetOptions = { computers: [] };

export interface TaskOnController {
  readonly presentation: () => EpicSessionPresentationState;
  readonly presentationKind: () => string;
  /** Detaches the task's surface, as hiding its tab does. */
  readonly hide: () => void;
  /** Every presentation kind the tab has shown, in order, repeats collapsed. */
  readonly kindsSeen: readonly string[];
}

export interface TaskOnShell extends TaskOnController {
  readonly result: RenderResult;
}

export interface PoolOnShell extends TaskOnShell {
  readonly socketAt: (index: number) => PoolEndpointSocket;
  readonly authority: SelectionAuthorityFixture;
  /** How many times the controller has asked for a dial to the pool. */
  readonly attempts: { readonly count: number };
  /**
   * Another task on the same pool, with no shell of its own: a second provider
   * tree resets what the first one's target reads.
   */
  readonly openTask: (ids: TaskIds) => TaskOnController;
  /** Sends the task's status and state snapshots on its own streams of `socket`. */
  readonly serveTask: (
    socket: PoolEndpointSocket,
    ids: TaskIds,
  ) => Promise<void>;
}

/** Opens the task on a pool that answers as `endpoint` scripts, under the real shell. */
export function openPoolTaskOnShell(
  endpoint: FakePoolEndpoint,
  fleet: FleetOptions,
): PoolOnShell {
  signInAs(POOL_TEST_USER_ID);
  const environment = installRealPoolEndpointEnvironment(endpoint, null);
  const controller = getEpicSessionController();
  const authority = mountTestSelectionAuthority({
    hosts: fleet.computers,
  });
  const epicByStream = new Map<PoolEndpointSocket, Map<number, string>>();
  endpoint.observer = {
    onSubscribe: (socket, streamId, json) => {
      const params = json.params;
      if (typeof params !== "object" || params === null) return;
      const epicId = "epicId" in params ? params.epicId : null;
      if (typeof epicId !== "string") return;
      const streams = epicByStream.get(socket) ?? new Map<number, string>();
      streams.set(streamId, epicId);
      epicByStream.set(socket, streams);
    },
    onClientStreamFrame: () => undefined,
  };
  const openTask = ({ epicId, tabId }: TaskIds): TaskOnController => {
    openTestEpicTab(tabId, epicId, "");
    const detachSurface = controller.attachSurface(epicId, tabId);
    const kindsSeen: string[] = [];
    const presentation = (): EpicSessionPresentationState =>
      controller.readTabSnapshot(epicId, tabId).presentation;
    const readKind = (): string => presentation().kind;
    const noteKind = (): void => {
      const kind = readKind();
      if (kindsSeen.at(-1) !== kind) kindsSeen.push(kind);
    };
    noteKind();
    controller.subscribe(noteKind);
    return {
      presentation,
      presentationKind: readKind,
      hide: detachSurface,
      kindsSeen,
    };
  };
  return {
    ...openTask(FIRST_TASK),
    result: renderSessionSurface(
      {
        controller,
        epicId: FIRST_TASK.epicId,
        tabId: FIRST_TASK.tabId,
      },
      [],
    ),
    authority,
    attempts: environment.attempts,
    openTask,
    serveTask: async (socket, { epicId }) => {
      const streams = epicByStream.get(socket) ?? new Map<number, string>();
      const streamOf = (method: string): number => {
        const found = socket.subscriptions
          .filter(
            ({ method: candidate, streamId }) =>
              candidate === method && streams.get(streamId) === epicId,
          )
          .at(-1);
        assertTestFixture(found, `expected ${method} for ${epicId}`);
        return found.streamId;
      };
      const status = await waitFor(() => streamOf("epic.status.subscribe"));
      act(() =>
        socket.sendStreamFrame(
          status,
          poolStatusLaneSnapshot(`${epicId}-served`),
          null,
        ),
      );
      const state = await waitFor(() => streamOf("epic.state.subscribe"));
      act(() =>
        socket.sendStreamFrame(
          state,
          poolStateLaneSnapshot(`${epicId}-served`, "Task"),
          null,
        ),
      );
    },
    socketAt: (index) => {
      const socket = endpoint.sockets.at(index);
      assertTestFixture(socket, `expected pool socket ${index}`);
      return socket;
    },
  };
}

/** The account whose sessions the controller's handles and cards belong to. */
export function signInAs(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: userId },
    contextMetadata: { userId, username: userId },
  });
}

export function signOut(): void {
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
}

export function advance(ms: number): Promise<void> {
  return act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/**
 * Serves every task in `tasks` on the pool, then ends the pool's session and
 * waits for each to show the card for a pool that cannot serve this app.
 * `backendForPhysicalDial` decides which dial answers without the app's RPC
 * floor; the first dial's answer is complete.
 */
export async function servedTasksLoseTheirPoolFloor(
  backendForPhysicalDial: (dial: number) => string,
  fleet: FleetOptions,
  tasks: readonly TaskIds[],
) {
  const endpoint = new FakePoolEndpoint("wss://pool.test/rpc-floor", {
    omittedStreamMethods: [],
    omittedRpcMethodsByBackend: { "no-floor": RELEASED_FLOOR_METHOD_NAMES },
    acknowledgeOpen: true,
    backendForPhysicalDial,
  });
  const shell = openPoolTaskOnShell(endpoint, fleet);
  const others = tasks.slice(1).map((ids) => shell.openTask(ids));
  const controllers = [shell, ...others];
  for (const [index, ids] of tasks.entries()) {
    await waitFor(() =>
      expect(
        shell
          .socketAt(0)
          .subscriptions.filter(
            ({ method }) => method === "epic.status.subscribe",
          ),
      ).toHaveLength(tasks.length),
    );
    await shell.serveTask(shell.socketAt(0), ids);
    await waitFor(() =>
      expect(controllers[index].presentationKind()).toBe("ready"),
    );
  }
  act(() => shell.socketAt(0).closeFromServer());
  await waitFor(
    () => expect(shell.result.getByText(COMPUTER_COPY)).toBeTruthy(),
    {
      timeout: 10_000,
    },
  );
  expect(shell.result.queryByRole("button", { name: "Retry" })).toBeNull();
  for (const task of controllers) {
    expect(task.presentation()).toMatchObject({
      kind: "failed",
      unserved: "computer",
    });
  }
  return { ...shell, endpoint };
}

/** The rig's resets, a controller of its own per test, and a clock the tests advance. */
export function useCloudRefusalHooks(): void {
  useWaitRigHooks();
  beforeEach(() => {
    // Reconnect backoff runs on this clock; waitFor advances it while it polls.
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
      ],
    });
    vi.stubGlobal("jest", { advanceTimersByTime: vi.advanceTimersByTime });
  });
  afterEach(() => {
    __resetEpicSessionControllerForTests();
    useSelectionAuthorityStore.getState().reset();
    vi.unstubAllGlobals();
  });
}

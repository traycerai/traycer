import type { ReactElement } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import {
  getEpicSessionController,
  type EpicSessionController,
} from "@/lib/registries/epic-session-controller";
import type { EpicSessionPresentation } from "@/lib/registries/epic-session-registry";
import { openTestEpicTab } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertPoolTaskLanes,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
  type CapturedPoolTaskSession,
  type PoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";

/** The task and the open tab a suite's pool session is built for. */
export interface PoolTaskTabIdentity {
  readonly epicId: string;
  readonly tabId: string;
  readonly tabName: string;
}

/**
 * A pool-served task opened in a tab, with the access coordinator mounted: the
 * pool transport is spied, the strip layout holds the tab (the coordinator
 * closes what it holds) and the controller has the surface attached.
 */
export function openPoolTab(identity: PoolTaskTabIdentity): {
  readonly controller: EpicSessionController;
  readonly spy: PoolTaskTransportSpy;
} {
  return mountPoolTab(identity, <EpicAccessCoordinator />);
}

/**
 * {@link openPoolTab} with the tree the suite mounts: `ui` holds the access
 * coordinator, inside whatever providers and siblings the case needs.
 */
export function mountPoolTab(
  identity: PoolTaskTabIdentity,
  ui: ReactElement,
): {
  readonly controller: EpicSessionController;
  readonly spy: PoolTaskTransportSpy;
} {
  const { epicId, tabId, tabName } = identity;
  const controller = getEpicSessionController();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  // No computer is listed, so the pool serves the task.
  mountTestSelectionAuthority({ hosts: [] });
  openTestEpicTab(tabId, epicId, tabName);
  const ref = { kind: "epic" as const, id: tabId };
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: `tab:epic:${tabId}`, ref }],
    activeItemId: `tab:epic:${tabId}`,
    stripOrder: [ref],
    systemTabs: { history: null, settings: null },
  });
  render(ui);
  controller.attachSurface(epicId, tabId);
  return { controller, spy };
}

/**
 * Every presentation the tab was given while it was open. The observer's
 * unsubscribe is pushed onto `stopObserving`, which the caller's cleanup runs.
 */
export function recordPresentations(
  controller: EpicSessionController,
  identity: Pick<PoolTaskTabIdentity, "epicId" | "tabId">,
  stopObserving: (() => void)[],
): EpicSessionPresentation["kind"][] {
  const { epicId, tabId } = identity;
  const kinds: EpicSessionPresentation["kind"][] = [];
  stopObserving.push(
    controller.subscribe(() => {
      if (!useEpicCanvasStore.getState().openTabOrder.includes(tabId)) return;
      kinds.push(controller.readTabSnapshot(epicId, tabId).presentation.kind);
    }),
  );
  return kinds;
}

/** The fatal the pool sends a lane of a task it lost. */
const ACCESS_DENIED_CLOSE = {
  kind: "fatalError" as const,
  details: {
    code: "EPIC_ACCESS_DENIED" as const,
    reason: "The task is no longer available to this viewer",
    incompatibleMethods: null,
    upgradeGuidance: null,
    retryable: false,
  },
  signInVerdict: null,
};

/** Opens both lanes of a pool session and gives each its first snapshot. */
export function seedLanes(
  session: CapturedPoolTaskSession | undefined,
  epoch: string,
  title: string,
): void {
  assertPoolTaskLanes(session, "expected the pool lanes being opened");
  act(() => {
    session.status.onConnectionStatus("open", null, null, null);
    session.state.onConnectionStatus("open", null, null, null);
    session.status.onSnapshot(poolStatusLaneSnapshot(epoch), true);
    session.state.onSnapshot(poolStateLaneSnapshot(epoch, title));
  });
}

/** The status lane's `permissionChanged` to no role, as the pool sends it. */
export function permissionLost(
  session: CapturedPoolTaskSession | undefined,
  epoch: string,
): void {
  assertPoolTaskLanes(session, "expected the pool lanes");
  const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
    hasBinaryPayload: false,
    authorityEpoch: epoch,
    securityEpoch: 2,
    kind: "permissionChanged",
    permissionRole: null,
  });
  if (frame.kind !== "permissionChanged") throw new Error("expected a loss");
  act(() => {
    session.status.onTransition(frame, true);
  });
}

/** The pool ends one lane with `EPIC_ACCESS_DENIED`. */
export function closeDenied(
  session: CapturedPoolTaskSession | undefined,
  lane: "status" | "state",
): void {
  assertPoolTaskLanes(session, "expected the pool lanes");
  act(() => {
    session[lane].onConnectionStatus("closed", ACCESS_DENIED_CLOSE, null, null);
  });
}

/** The tab is closed, or it was given the "failed" presentation. */
export async function settled(
  presented: readonly string[],
  tabId: string,
): Promise<void> {
  await waitFor(() =>
    expect(
      !useEpicCanvasStore.getState().openTabOrder.includes(tabId) ||
        presented.includes("failed"),
    ).toBe(true),
  );
}

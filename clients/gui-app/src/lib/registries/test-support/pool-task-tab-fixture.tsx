import { render } from "@testing-library/react";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import {
  getEpicSessionController,
  type EpicSessionController,
} from "@/lib/registries/epic-session-controller";
import type { EpicSessionPresentation } from "@/lib/registries/epic-session-registry";
import { openTestEpicTab } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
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
  render(<EpicAccessCoordinator />);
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

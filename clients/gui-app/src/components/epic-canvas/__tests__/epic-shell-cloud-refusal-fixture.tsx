import type { RenderResult } from "@testing-library/react";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { openTestEpicTab } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  assertTestFixture,
  type FakePoolEndpoint,
  type PoolEndpointSocket,
  type PoolTransportForTest,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { installRealPoolEndpointEnvironment } from "@/lib/registries/test-support/real-pool-endpoint-environment";
import { renderSessionSurface } from "./epic-shell-typing-render";

const EPIC_ID = "epic-cloud-refusal";
const TAB_ID = "tab-cloud-refusal";

export interface PoolTaskOnShell {
  readonly result: RenderResult;
  readonly presentationKind: () => string;
  readonly socketAt: (index: number) => PoolEndpointSocket;
  /** Another real transport the app opens to the pool: a later dial. */
  readonly dialPoolAgain: () => PoolTransportForTest;
}

/** Opens the task on a pool that answers as `endpoint` scripts, under the real shell. */
export function openPoolTaskOnShell(
  endpoint: FakePoolEndpoint,
): PoolTaskOnShell {
  const environment = installRealPoolEndpointEnvironment(endpoint, null);
  const controller = getEpicSessionController();
  mountTestSelectionAuthority({ hosts: [] });
  openTestEpicTab(TAB_ID, EPIC_ID, "");
  controller.attachSurface(EPIC_ID, TAB_ID);
  const rig = { controller, epicId: EPIC_ID, tabId: TAB_ID };
  return {
    result: renderSessionSurface(rig),
    presentationKind: () =>
      controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
    dialPoolAgain: () => environment.openPoolTransport(endpoint),
    socketAt: (index) => {
      const socket = endpoint.sockets.at(index);
      assertTestFixture(socket, `expected pool socket ${index}`);
      return socket;
    },
  };
}

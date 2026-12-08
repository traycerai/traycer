import type { RenderResult } from "@testing-library/react";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { openTestEpicTab } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  assertTestFixture,
  type FakePoolEndpoint,
  type PoolEndpointSocket,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { installRealPoolEndpointEnvironment } from "@/lib/registries/test-support/real-pool-endpoint-environment";
import { renderSessionSurface } from "./epic-shell-typing-render";

const EPIC_ID = "epic-cloud-refusal";
const TAB_ID = "tab-cloud-refusal";

export interface PoolTaskOnShell {
  readonly result: RenderResult;
  readonly presentationKind: () => string;
  readonly socketAt: (index: number) => PoolEndpointSocket;
  /** Every presentation kind the tab has shown, in order, repeats collapsed. */
  readonly kindsSeen: readonly string[];
}

/** Opens the task on a pool that answers as `endpoint` scripts, under the real shell. */
export function openPoolTaskOnShell(
  endpoint: FakePoolEndpoint,
): PoolTaskOnShell {
  installRealPoolEndpointEnvironment(endpoint, null);
  const controller = getEpicSessionController();
  mountTestSelectionAuthority({ hosts: [] });
  openTestEpicTab(TAB_ID, EPIC_ID, "");
  controller.attachSurface(EPIC_ID, TAB_ID);
  const kindsSeen: string[] = [];
  const noteKind = (): void => {
    const { kind } = controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation;
    if (kindsSeen.at(-1) !== kind) kindsSeen.push(kind);
  };
  noteKind();
  controller.subscribe(noteKind);
  const rig = { controller, epicId: EPIC_ID, tabId: TAB_ID };
  return {
    result: renderSessionSurface(rig),
    presentationKind: () =>
      controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
    kindsSeen,
    socketAt: (index) => {
      const socket = endpoint.sockets.at(index);
      assertTestFixture(socket, `expected pool socket ${index}`);
      return socket;
    },
  };
}

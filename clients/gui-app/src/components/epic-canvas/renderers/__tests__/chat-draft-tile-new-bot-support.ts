import "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import {
  bodySeam,
  CLAUDE_SETTINGS,
  endDraftTileCase,
  startDraftTileCase,
  type MountedTileRig,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import type { ComponentProps } from "react";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type * as HostWorkspaceSelector from "@/components/home/host-workspace-selector/host-workspace-selector";
import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

type WorkspaceControlsProps = ComponentProps<
  typeof HostWorkspaceSelector.ActiveHostWorkspaceControls
>;

const controlsSeam = vi.hoisted(
  (): { latest: WorkspaceControlsProps | null } => ({ latest: null }),
);

vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  async (importOriginal) => ({
    ...(await importOriginal<typeof HostWorkspaceSelector>()),
    ActiveHostWorkspaceControls: (props: WorkspaceControlsProps) => {
      controlsSeam.latest = props;
      return null;
    },
  }),
);

export { controlsSeam };

export const HOST_B = "host-draft-tile-b";
export const HOST_C = "host-draft-tile-c";

export function remoteHost(hostId: string): HostDirectoryEntry {
  return { ...mockRemoteHostEntry, hostId, version: MINIMUM_HOST_VERSION };
}

// What the composer picks when nothing carried over names an offered model.
export const CATALOG_DEFAULT_MODEL = "catalog-default-model";

export const NO_BINDING = { binding: null, missingWorktreePaths: [] };

export function settingsFor(model: string): ChatRunSettings {
  return { ...CLAUDE_SETTINGS, model };
}

export function composerBody(): ComposerBodyProps {
  if (bodySeam.latestProps === null) throw new Error("no composer yet");
  return bodySeam.latestProps;
}

export function controls(): WorkspaceControlsProps {
  if (controlsSeam.latest === null) throw new Error("no computer controls");
  return controlsSeam.latest;
}

export function runSettings(): ChatRunSettings {
  return buildChatRunSettings(composerBody().toolbarStore.getState());
}

export function switchComputer(hostId: string): void {
  const scope = controls().hostScope;
  if (scope.kind !== "selected") throw new Error("no computer to pick");
  act(() => {
    scope.onSelect(hostId);
  });
}

export function answered(
  messenger: MockHostMessenger<HostRpcRegistry>,
  method: keyof HostRpcRegistry,
): number {
  return messenger.phases.filter(
    (phase) => phase.kind === "response" && phase.method === method,
  ).length;
}

export function claudeSignedInWithWorkAccount(): ResponseOfMethod<
  HostRpcRegistry,
  "providers.list"
> {
  return {
    providers: [
      providerState({
        providerId: "claude-code",
        authStatus: "authenticated",
        profiles: [
          legacyProfile({
            profileId: "work",
            label: "Work",
            kind: "managed",
            enabled: true,
            authStatus: "authenticated",
          }),
        ],
      }),
    ],
    native: null,
  };
}

export function tiles(rig: MountedTileRig) {
  return Object.values(
    useEpicCanvasStore.getState().canvasByTabId[rig.tabId]?.tilesByInstanceId ??
      {},
  );
}

beforeEach(() => {
  startDraftTileCase();
  controlsSeam.latest = null;
});

afterEach(endDraftTileCase);

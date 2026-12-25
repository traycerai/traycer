/** Which agent a New bot tab shows after it moves to another computer. */
import {
  bodySeam,
  claudeCatalog,
  CLAUDE_SETTINGS,
  endDraftTileCase,
  HOST,
  mountDraftTileRig,
  startDraftTileCase,
  USER,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import type { ComponentProps } from "react";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { untilClockless } from "@/__tests__/until-clockless";
import type * as HostWorkspaceSelector from "@/components/home/host-workspace-selector/host-workspace-selector";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";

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

const HOST_B = "host-draft-tile-b";
const CATALOG_DEFAULT_MODEL = "catalog-default-model";

const REMEMBERED: ChatRunSettings = {
  ...CLAUDE_SETTINGS,
  model: "model-a",
  profileId: "work",
};

function claudeAccounts(
  profileId: string,
): ResponseOfMethod<HostRpcRegistry, "providers.list"> {
  return {
    providers: [
      providerState({
        providerId: "claude-code",
        authStatus: "authenticated",
        profiles: [
          legacyProfile({
            profileId,
            label: profileId,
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

function toolbarState() {
  if (bodySeam.latestProps === null) throw new Error("no composer yet");
  return bodySeam.latestProps.toolbarStore.getState();
}

function runSettings(): ChatRunSettings {
  return buildChatRunSettings(toolbarState());
}

function switchComputer(hostId: string): void {
  const scope = controlsSeam.latest?.hostScope;
  if (scope?.kind !== "selected") throw new Error("no computer to pick");
  act(() => {
    scope.onSelect(hostId);
  });
}

function askedOf(
  messenger: MockHostMessenger<HostRpcRegistry>,
  hostId: string,
  method: keyof HostRpcRegistry,
): boolean {
  return messenger.calls.some(
    (call) =>
      call.method === method && call.authority.endpoint.hostId === hostId,
  );
}

/**
 * A New bot tab on `HOST`, which remembers `REMEMBERED`, then moved to
 * `HOST_B`, which remembers nothing and lists only `accountOnHostB`.
 */
async function movedToAComputerWithNothing(input: {
  readonly botsUsed: ReadonlyArray<string>;
  readonly accountOnHostB: string;
}) {
  // One messenger answers for both computers, so the case says which it is on.
  let listedAccount = "work";
  const { messenger, queryClient } = await mountDraftTileRig({
    thread: null,
    remoteHosts: [
      {
        ...mockRemoteHostEntry,
        hostId: HOST_B,
        version: MINIMUM_HOST_VERSION,
      },
    ],
    rows: input.botsUsed.map((chatId) =>
      chatProjection(chatId, { hostId: HOST, userId: USER, createdAt: 1 }),
    ),
    prepareDraft: () => {
      useComposerRunSettingsStore
        .getState()
        .setGlobalRunSettings(HOST, REMEMBERED, 1);
      return Promise.resolve();
    },
    handlers: {
      ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a", "latest-model"], []),
      "providers.list": () => claudeAccounts(listedAccount),
      "worktree.getBinding": () => ({
        binding: null,
        missingWorktreePaths: [],
      }),
      "epic.getChatRunSettings": () => ({
        settings: { ...CLAUDE_SETTINGS, model: "latest-model" },
      }),
    },
  });
  await untilClockless(
    () =>
      runSettings().model === "model-a" && runSettings().profileId === "work",
  );

  listedAccount = input.accountOnHostB;
  switchComputer(HOST_B);
  await untilClockless(
    () =>
      askedOf(messenger, HOST_B, "providers.list") &&
      askedOf(messenger, HOST_B, "agent.gui.listModels") &&
      queryClient.isFetching() === 0,
  );
  return { messenger };
}

function runSettingsReads(messenger: MockHostMessenger<HostRpcRegistry>) {
  return messenger.calls.filter(
    (call) => call.method === "epic.getChatRunSettings",
  );
}

beforeEach(() => {
  startDraftTileCase();
  controlsSeam.latest = null;
});

afterEach(endDraftTileCase);

describe("a New bot tab moved to a computer with no last used agent", () => {
  it("keeps the model it showed, not the task's latest bot's, without an account that computer lacks", async () => {
    const { messenger } = await movedToAComputerWithNothing({
      botsUsed: ["chat-a"],
      accountOnHostB: "personal",
    });

    await untilClockless(
      () => toolbarState().values.selection.profileId === null,
    );
    expect(runSettings()).toMatchObject({
      model: "model-a",
      profileId: null,
    });
    expect(runSettingsReads(messenger)).toEqual([]);
  });

  it("keeps the model and account it showed in a task with no bot", async () => {
    await movedToAComputerWithNothing({
      botsUsed: [],
      accountOnHostB: "work",
    });

    expect(runSettings()).toMatchObject({
      model: "model-a",
      profileId: "work",
    });
    expect(
      useComposerRunSettingsStore.getState().getGlobalRunSettings(HOST_B),
    ).toBeNull();
  });
});

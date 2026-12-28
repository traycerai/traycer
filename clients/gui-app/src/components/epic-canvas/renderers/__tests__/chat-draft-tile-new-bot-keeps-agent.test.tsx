/** Which agent a New bot tab shows after it moves to another computer. */
import {
  providerRow,
  harnessRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  bodySeam,
  claudeCatalog,
  CLAUDE_SETTINGS,
  endDraftTileCase,
  EPIC,
  HOST,
  mountDraftTileRig,
  startDraftTileCase,
  USER,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import {
  editChatDraft,
  readChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { model } from "@/components/chat/composer/__tests__/profile-rate-limit-fixtures";
import { inlineHashOnlyImageBytes } from "@/lib/composer/image-atoms";
import * as images from "@/lib/drafts/draft-image-retry-content";
import type { ComponentProps } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen } from "@testing-library/react";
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
const HOST_C = "host-draft-tile-c";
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

/** The record from before settings were kept per computer, if one exists. */
type OldRecord = "none" | "global" | "task";

const OLD_SETTINGS: ChatRunSettings = {
  ...CLAUDE_SETTINGS,
  model: "old-model",
};

function remoteHost(hostId: string) {
  return { ...mockRemoteHostEntry, hostId, version: MINIMUM_HOST_VERSION };
}

function claudeHandlers() {
  return {
    ...claudeCatalog(
      [CATALOG_DEFAULT_MODEL, "model-a", "latest-model", "old-model"],
      [],
    ),
    "worktree.getBinding": () => ({
      binding: null,
      missingWorktreePaths: [],
    }),
  };
}

/** Moves the tab to `HOST_B` and waits until its lists have answered. */
async function moveToHostB(
  messenger: MockHostMessenger<HostRpcRegistry>,
  queryClient: QueryClient,
): Promise<void> {
  switchComputer(HOST_B);
  await untilClockless(
    () =>
      askedOf(messenger, HOST_B, "providers.list") &&
      askedOf(messenger, HOST_B, "agent.gui.listModels") &&
      queryClient.isFetching() === 0,
  );
}

function rememberOnHost(oldRecord: OldRecord): void {
  const runs = useComposerRunSettingsStore.getState();
  if (oldRecord === "task") {
    // A task's old record outranks what a computer ran in other tasks, so the
    // computer's own settings have to be this task's.
    runs.setEpicRunSettings(EPIC, HOST, REMEMBERED, 1);
    useComposerRunSettingsStore.setState({
      legacyEpicRunSettingsByEpicId: {
        [EPIC]: { settings: OLD_SETTINGS, updatedAt: 1 },
      },
    });
    return;
  }
  runs.setGlobalRunSettings(HOST, REMEMBERED, 1);
  if (oldRecord === "global") {
    useComposerRunSettingsStore.setState({
      legacyGlobalLastRunSettings: OLD_SETTINGS,
    });
  }
}

/**
 * A New bot tab on `HOST`, which remembers `REMEMBERED`, then moved to
 * `HOST_B`, which remembers nothing and lists only `accountOnHostB`.
 */
async function movedToAComputerWithNothing(input: {
  readonly botsUsed: ReadonlyArray<string>;
  readonly accountOnHostB: string;
  readonly oldRecord: OldRecord;
}) {
  // One messenger answers for both computers, so the case says which it is on.
  let listedAccount = "work";
  const { messenger, queryClient } = await mountDraftTileRig({
    thread: null,
    remoteHosts: [remoteHost(HOST_B)],
    rows: input.botsUsed.map((chatId) =>
      chatProjection(chatId, { hostId: HOST, userId: USER, createdAt: 1 }),
    ),
    prepareDraft: () => {
      rememberOnHost(input.oldRecord);
      return Promise.resolve();
    },
    handlers: {
      ...claudeHandlers(),
      "providers.list": () => claudeAccounts(listedAccount),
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
  await moveToHostB(messenger, queryClient);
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

it("keeps an unsent image draft editable and waits for installation before retry", async () => {
  const hash = "a".repeat(64);
  const content = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "pic",
              fileName: "pic.png",
              mimeType: "image/png",
              hash,
            },
          },
        ],
      },
    ],
  };
  const retry = vi
    .spyOn(images, "reinlineRefusedSendContent")
    .mockResolvedValueOnce({ content, unresolved: [hash] })
    .mockResolvedValue({
      content: inlineHashOnlyImageBytes(content, new Map([[hash, "AA=="]])),
      unresolved: [],
    });
  let downloading = false;
  const provider = () => ({
    providers: [
      providerRow(
        "pi",
        downloading
          ? { status: "downloading", percent: null }
          : { status: "installed", version: "1" },
      ),
    ],
    native: null,
  });
  const { draft, messenger, queryClient } = await mountDraftTileRig({
    thread: null,
    remoteHosts: [],
    rows: [],
    prepareDraft: async (created) => {
      await editChatDraft(created, { content });
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(
          EPIC,
          HOST,
          { ...CLAUDE_SETTINGS, harnessId: "pi", model: "saved-model" },
          1,
        );
    },
    handlers: {
      ...claudeHandlers(),
      "providers.list": provider,
      "agent.gui.listHarnesses": () => ({
        harnesses: [harnessRow("pi", { available: !downloading })],
      }),
      "agent.gui.listModels": ({ harnessId }) => ({
        harnessId,
        models: [{ ...model("saved-model", "Saved"), harnessId }],
      }),
      "epic.createChat": (request) => ({
        chatId: request.chatId,
        resolution: "created",
      }),
    },
  });
  try {
    await untilClockless(() => !!bodySeam.latestProps?.canSubmit);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(
      () =>
        retry.mock.calls.length === 1 &&
        bodySeam.latestProps?.canSubmit === true,
    );
    expect(askedOf(messenger, HOST, "epic.createChat")).toBe(false);
    expect((await readChatDraft(USER, draft.id))?.submission).toBeNull();
    const update = async () => {
      await act(async () => {
        await queryClient.invalidateQueries({
          predicate: (q) => q.queryKey.includes("providers.list"),
        });
      });
    };
    downloading = true;
    await update();
    await untilClockless(() => toolbarState().catalog.waitingForPack === true);
    await act(async () => {
      await bodySeam.latestProps?.onSubmit();
    });
    expect(bodySeam.latestProps?.canSubmit).toBe(false);
    expect(askedOf(messenger, HOST, "epic.createChat")).toBe(false);
    downloading = false;
    await update();
    await untilClockless(() => !!bodySeam.latestProps?.canSubmit);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(() => askedOf(messenger, HOST, "epic.createChat"));
    expect(retry).toHaveBeenCalledTimes(2);
  } finally {
    retry.mockRestore();
  }
});
it("holds the saved model on a failed pack in an unsent New bot tab", async () => {
  const { messenger, queryClient } = await mountDraftTileRig({
    thread: null,
    remoteHosts: [],
    rows: [],
    prepareDraft: () => {
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(
          EPIC,
          HOST,
          { ...CLAUDE_SETTINGS, harnessId: "pi", model: "saved-model" },
          1,
        );
      return Promise.resolve();
    },
    handlers: {
      ...claudeHandlers(),
      "providers.list": () => ({
        providers: [
          providerRow("pi", {
            status: "error",
            reason: "network",
            message: "offline",
            retryAtMs: null,
          }),
        ],
        native: null,
      }),
      "agent.gui.listHarnesses": () => ({
        harnesses: [
          harnessRow("pi", { available: false }),
          harnessRow("claude", {}),
        ],
      }),
    },
  });
  await untilClockless(
    () =>
      askedOf(messenger, HOST, "agent.gui.listHarnesses") &&
      askedOf(messenger, HOST, "providers.list") &&
      queryClient.isFetching() === 0,
  );
  expect(toolbarState().selection).toMatchObject({
    harnessId: "pi",
    modelSlug: "saved-model",
  });
  expect(toolbarState().catalog.waitingForPack).toBe(true);
  expect(bodySeam.latestProps?.canSubmit).toBe(false);
});

describe("a New bot tab moved to a computer with no last used agent", () => {
  it("keeps the model it showed, not the task's latest bot's, without an account that computer lacks", async () => {
    const { messenger } = await movedToAComputerWithNothing({
      botsUsed: ["chat-a"],
      accountOnHostB: "personal",
      oldRecord: "none",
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
      oldRecord: "none",
    });

    expect(runSettings()).toMatchObject({
      model: "model-a",
      profileId: "work",
    });
    expect(
      useComposerRunSettingsStore.getState().getGlobalRunSettings(HOST_B),
    ).toBeNull();
  });

  it.each<{ readonly oldRecord: OldRecord }>([
    { oldRecord: "global" },
    { oldRecord: "task" },
  ])(
    "keeps the model it showed over an old $oldRecord record",
    async ({ oldRecord }) => {
      await movedToAComputerWithNothing({
        botsUsed: [],
        accountOnHostB: "work",
        oldRecord,
      });

      expect(runSettings().model).toBe("model-a");
    },
  );

  it("keeps the model a bot on its first computer gave it, not a newer bot's", async () => {
    const { messenger, queryClient } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteHost(HOST_B), remoteHost(HOST_C)],
      rows: [
        chatProjection("chat-a", {
          hostId: HOST,
          userId: USER,
          createdAt: 1,
          settings: { ...CLAUDE_SETTINGS, model: "model-a" },
        }),
        chatProjection("chat-c", {
          hostId: HOST_C,
          userId: USER,
          createdAt: 2,
          settings: { ...CLAUDE_SETTINGS, model: "latest-model" },
        }),
      ],
      prepareDraft: () => Promise.resolve(),
      handlers: {
        ...claudeHandlers(),
        "providers.list": () => claudeAccounts("work"),
      },
    });
    await untilClockless(() => runSettings().model === "model-a");

    await moveToHostB(messenger, queryClient);

    expect(runSettings().model).toBe("model-a");
  });
});

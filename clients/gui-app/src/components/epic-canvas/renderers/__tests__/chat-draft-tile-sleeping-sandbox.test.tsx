import {
  bodySeam,
  claudeCatalog,
  CLAUDE_SETTINGS,
  doc,
  endDraftTileCase,
  EPIC,
  mountDraftTileRig,
  startDraftTileCase,
  USER,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import type { ReactNode } from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { untilClockless } from "@/__tests__/until-clockless";
import { renderTile } from "@/components/epic-canvas/renderers/tile-render";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { AuthService } from "@/lib/auth/auth-service";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  editChatDraft,
  setChatDraftHost,
} from "@/stores/task-bots/chat-draft-store";

// The tab as the canvas draws it, with the cover a sandbox's tiles can take.
vi.mock(
  "@/components/epic-canvas/renderers/__tests__/canvas-draft-tile",
  () => ({
    CanvasDraftTile: (props: {
      readonly epicId: string;
      readonly tabId: string;
      readonly instanceId: string;
    }): ReactNode => {
      const node = useEpicCanvasStore(
        (state) =>
          state.canvasByTabId[props.tabId]?.tilesByInstanceId[props.instanceId],
      );
      return node === undefined
        ? null
        : renderTile({
            node,
            viewTabId: props.tabId,
            tileId: "pane-1",
            epicId: props.epicId,
            isActive: true,
          });
    },
  }),
);

const SANDBOX = "host-draft-sandbox";

function sandboxEntry(state: SandboxSummary["state"]): HostDirectoryEntry {
  return {
    ...remoteEntry(SANDBOX, { ...sandboxFacts(null), state }),
    version: MINIMUM_HOST_VERSION,
  };
}

let row: SandboxSummary;

beforeEach(() => {
  startDraftTileCase();
  row = sandboxSummaryFixture({
    hostId: SANDBOX,
    displayName: "build-box",
    environmentId: "env-personal",
  });
  vi.spyOn(AuthService.prototype, "listSandboxes").mockImplementation(() =>
    Promise.resolve({ kind: "ok", response: { sandboxes: [row] } }),
  );
});
afterEach(() => {
  endDraftTileCase();
  vi.restoreAllMocks();
});

async function mountOnSandbox(state: SandboxSummary["state"], text: string) {
  row = { ...row, state };
  const rig = await mountDraftTileRig({
    thread: null,
    remoteHosts: [sandboxEntry(state)],
    rows: [],
    prepareDraft: async (created) => {
      if (text !== "") await editChatDraft(created, { content: doc(text) });
      await setChatDraftHost(
        { userId: USER, id: created.id },
        SANDBOX,
        "person",
      );
      useComposerRunSettingsStore
        .getState()
        .setGlobalRunSettings(SANDBOX, CLAUDE_SETTINGS, 1);
    },
    handlers: claudeCatalog([CLAUDE_SETTINGS.model], []),
  });
  act(() => {
    useEpicCanvasStore
      .getState()
      .updateChatDraftTileHost(EPIC, rig.draft.id, SANDBOX);
  });
  return rig;
}

describe("a New bot tab whose sandbox is not awake", () => {
  it("keeps its message box while the sandbox resumes, leaves the word to the computer picker, and sends only once it is awake", async () => {
    const rig = await mountOnSandbox("resuming", "build it");

    await untilClockless(
      () =>
        bodySeam.latestProps?.workspaceDisabledHint ===
        "You can send once build-box is awake.",
    );
    expect(screen.queryByText("Resuming build-box · pending")).toBeNull();
    const box = screen.getByTestId("draft-box");
    expect(box.closest("[inert]")).toBeNull();
    expect(screen.queryByTestId("sandbox-tile-overlay")).toBeNull();
    expect(bodySeam.latestProps?.canSubmit).toBe(false);

    row = { ...row, state: "awake" };
    await act(async () => {
      await rig.replaceRemoteHosts([sandboxEntry("awake")]);
      await rig.queryClient.invalidateQueries({
        queryKey: sandboxQueryKeys.listAll(),
      });
    });
    await untilClockless(() => bodySeam.latestProps?.canSubmit === true);
    expect(screen.getByTestId("draft-box")).toBe(box);
  });

  it("offers Resume under a box with a message in it, and reads as resuming once pressed", async () => {
    vi.spyOn(AuthService.prototype, "runSandboxVerb").mockImplementation(
      () => new Promise(() => undefined),
    );
    await mountOnSandbox("suspended", "build it");

    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));

    expect(
      await screen.findByText("Resuming build-box · pending"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    expect(bodySeam.latestProps?.canSubmit).toBe(false);
  });

  it("adds nothing to an empty box, and typing wakes the sandbox once", async () => {
    const run = vi
      .spyOn(AuthService.prototype, "runSandboxVerb")
      .mockImplementation(() => new Promise(() => undefined));
    await mountOnSandbox("suspended", "");
    await untilClockless(
      () =>
        bodySeam.latestProps?.workspaceDisabledHint ===
        "You can send once build-box is awake.",
    );
    expect(screen.queryByRole("button", { name: /Resume|Wake/ })).toBeNull();

    act(() => bodySeam.latestProps?.onAuthoredDocumentChange?.());
    await untilClockless(() => run.mock.calls.length > 0);
    act(() => bodySeam.latestProps?.onAuthoredDocumentChange?.());

    expect(run.mock.calls.map(([id, verb]) => [id, verb])).toEqual([
      [row.id, "resume"],
    ]);
  });

  it("offers Resume in an empty box once the start that typing asked for failed", async () => {
    const run = vi
      .spyOn(AuthService.prototype, "runSandboxVerb")
      .mockResolvedValue({ kind: "network-error", detail: "offline" });
    await mountOnSandbox("suspended", "");
    await untilClockless(
      () =>
        bodySeam.latestProps?.workspaceDisabledHint ===
        "You can send once build-box is awake.",
    );

    act(() => bodySeam.latestProps?.onAuthoredDocumentChange?.());

    expect(await screen.findByRole("button", { name: "Resume" })).toBeTruthy();
    expect(screen.queryByText(/resumes when you type/)).toBeNull();
    expect(run).toHaveBeenCalled();
  });

  it("says that it checks whose credits a sleeping sandbox uses, and typing does not wake it", async () => {
    const run = vi.spyOn(AuthService.prototype, "runSandboxVerb");
    row = {
      ...row,
      environmentId: "env-unread-team",
      createdBy: { userId: "user-other", displayName: "Other" },
    };
    await mountOnSandbox("suspended", "");

    expect(
      await screen.findByText(
        "build-box is suspended. Checking whose credits it uses before it can resume.",
      ),
    ).toBeTruthy();
    act(() => bodySeam.latestProps?.onAuthoredDocumentChange?.());

    expect(run).not.toHaveBeenCalled();
    expect(bodySeam.latestProps?.canSubmit).toBe(false);
  });
});

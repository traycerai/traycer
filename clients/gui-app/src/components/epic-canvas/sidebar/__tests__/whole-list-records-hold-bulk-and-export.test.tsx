import {
  holdRecords,
  holdStatus,
  serveWholeListTask,
  serveFreshExport,
  ARTIFACT_ID,
  queuedWrites,
  expectOneQueuedDelete,
  openRowMenu,
  exporting,
  openHandle,
  type ServedTask,
  storeReaches,
  serveWholeListWith,
  deliverWholeListRemoval,
} from "./whole-list-records-hold-test-support";
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AUTHENTICATED_USER_FIXTURE_ID as USER_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicSnapshotLoaded } from "@/lib/epic-selectors";
import { SwitcherArtifactsList } from "@/components/epic-canvas/mobile/switcher-artifacts-list";
import { EPIC_ID, TAB_ID } from "./whole-list-records-hold-sidebar";
import {
  deriveEpicWriteCommandAlert,
  summarizeEpicWriteCommands,
} from "@/lib/epic-sync-pill-state";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The computer refuses the task for good: the connection reads closed. */
async function closeConnection(task: ServedTask): Promise<void> {
  act(() =>
    task.status.socket.sendFatal(task.status.streamId, {
      code: "INTERNAL_ERROR",
      reason: "The task stream ended",
      retryable: false,
      incompatibleMethods: null,
      upgradeGuidance: null,
    }),
  );
  await act(() =>
    storeReaches((state) => state.hostTransportStatus === "closed"),
  );
}

describe.each([
  { stream: "records", hold: holdRecords },
  { stream: "status", hold: holdStatus },
])(
  "a whole-list task's sidebar while its $stream stream reopens",
  ({ hold }) => {
    it("keeps the selection and queues one bulk Delete during the hold without a dialog", async () => {
      const task = await serveWholeListTask();
      fireEvent.pointerDown(
        await screen.findByRole("button", { name: "More artifact actions" }),
        { button: 0, ctrlKey: false },
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Select artifacts" }),
      );
      fireEvent.click(screen.getByTestId(`epic-sidebar-select-${ARTIFACT_ID}`));
      const count = screen.getByTestId("epic-sidebar-artifact-selection-count");

      await hold(task);

      expect(screen.getByTestId("epic-sidebar-artifact-selection-count")).toBe(
        count,
      );
      expect(count.textContent).toBe("1 selected");
      expect(queuedWrites()).toBe("[]");
      fireEvent.click(
        screen.getByRole("button", { name: "Delete 1 selected artifact" }),
      );

      expect(screen.queryByRole("dialog")).toBeNull();
      await expectOneQueuedDelete();
    });
  },
);

describe("a whole-list task refused for good", () => {
  it("replaces the panel, its open Rename draft included, with the task's error", async () => {
    const task = await serveWholeListTask();
    openRowMenu();
    fireEvent.click(
      await screen.findByTestId(`epic-sidebar-rename-${ARTIFACT_ID}`),
    );
    await screen.findByTestId(`epic-sidebar-rename-input-${ARTIFACT_ID}`);
    await holdRecords(task);

    await closeConnection(task);

    expect(
      screen
        .getByTestId("snapshot-error-banner")
        .getAttribute("data-error-code"),
    ).toBe("INTERNAL_ERROR");
    expect(
      screen.queryByTestId(`epic-sidebar-rename-input-${ARTIFACT_ID}`),
    ).toBeNull();
    expect(screen.queryByTestId(`epic-sidebar-item-${ARTIFACT_ID}`)).toBeNull();
  });
});

/** Starts the open row's Markdown export and stops it inside the builder. */
async function exportUpToTheArchive(task: ServedTask) {
  const building = Promise.withResolvers<void>();
  const archive = Promise.withResolvers<{
    readonly blob: Blob;
    readonly suggestedName: string;
  }>();
  exporting.create.mockImplementation(() => {
    building.resolve();
    return archive.promise;
  });
  exporting.save.mockResolvedValue(null);
  const settled = Promise.withResolvers<string>();
  task.queries.getMutationCache().subscribe((event) => {
    if (event.type !== "updated") return;
    const { type } = event.action;
    if (type === "success" || type === "error") settled.resolve(type);
  });
  openRowMenu();
  const item = await screen.findByTestId(
    `epic-sidebar-export-markdown-${ARTIFACT_ID}`,
  );
  const prematureSettlement = settled.promise.then((type): never => {
    throw new Error(
      `Export reported ${type} before reaching the archive builder`,
    );
  });
  await Promise.race([
    serveFreshExport(task, () => fireEvent.click(item)),
    prematureSettlement,
  ]);
  await act(() => Promise.race([building.promise, prematureSettlement]));
  /** Hands the builder's archive over and answers how the export ended. */
  return async (): Promise<string> => {
    await act(async () => {
      archive.resolve({
        blob: new Blob(["# Held spec"]),
        suggestedName: "a.md",
      });
      await settled.promise;
    });
    return settled.promise;
  };
}

describe("a whole-list export whose archive is still being built", () => {
  it.each([
    { stream: "records", hold: holdRecords },
    { stream: "status", hold: holdStatus },
  ])("saves it while the $stream stream reopens", async ({ hold }) => {
    const task = await serveWholeListTask();
    const release = await exportUpToTheArchive(task);
    await hold(task);

    expect(await release()).toBe("success");
    expect(exporting.save).toHaveBeenCalledTimes(1);
  });

  it("fails, and saves nothing, once the person has signed out", async () => {
    const task = await serveWholeListTask();
    const session = openHandle();
    const release = await exportUpToTheArchive(task);
    await holdRecords(task);

    act(() =>
      useAuthStore.setState({
        status: "signed-out",
        profile: null,
        contextMetadata: null,
        namedRetirementAccountId: USER_ID,
      }),
    );
    expect(session.store.getState().writeSessionEnded).toBe(true);

    expect(await release()).toBe("error");
    expect(exporting.save).not.toHaveBeenCalled();
  });
});

function WholeListPhone() {
  const handle = useMaybeOpenEpicHandle();
  const loaded = useEpicSnapshotLoaded();
  if (handle === null || !loaded) return null;
  return (
    <SwitcherArtifactsList
      epicId={EPIC_ID}
      tabId={TAB_ID}
      onClose={() => undefined}
    />
  );
}

it.each(["row menu", "selection", "phone"] as const)(
  "keeps the saved rename when the whole-list %s Delete arrives first",
  async (surface) => {
    const phone = surface === "phone";
    const task = phone
      ? await serveWholeListWith(
          <WholeListPhone />,
          `switcher-artifact-row-${ARTIFACT_ID}`,
        )
      : await serveWholeListTask();
    const deletion = Promise.withResolvers<() => void>();
    task.endpoint.requestHandler = (socket, streamId, frame) => {
      const answer = (result: { updated: true } | { deleted: true }) =>
        socket.sendResponse(streamId, {
          requestId: frame.requestId,
          method: frame.method,
          result,
          error: null,
        });
      if (frame.method === "epic.renameArtifact") answer({ updated: true });
      if (frame.method === "epic.deleteArtifact")
        deletion.resolve(() => answer({ deleted: true }));
    };
    const state = openHandle().store.getState;
    const title = "Saved before Delete";
    const renameId = await act(() =>
      state().enqueueWriteCommand({
        kind: "rename-artifact",
        artifactId: ARTIFACT_ID,
        title,
      }),
    );
    if (renameId === null) throw new Error("expected the rename to queue");
    await expect(
      act(() => state().waitForWriteCommand(renameId)),
    ).resolves.toMatchObject({
      state: "committed",
    });

    if (surface === "selection") {
      fireEvent.pointerDown(
        await screen.findByRole("button", { name: "More artifact actions" }),
        { button: 0 },
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Select artifacts" }),
      );
      fireEvent.click(
        await screen.findByTestId(`epic-sidebar-select-${ARTIFACT_ID}`),
      );
      fireEvent.click(
        await screen.findByTestId("epic-sidebar-delete-selected-artifacts"),
      );
    } else {
      const prefix = phone ? "switcher" : "epic-sidebar";
      fireEvent.pointerDown(
        await screen.findByTestId(`${prefix}-more-${ARTIFACT_ID}`),
        { button: 0 },
      );
      fireEvent.click(
        await screen.findByTestId(`${prefix}-delete-${ARTIFACT_ID}`),
      );
    }
    const acknowledge = await act(() => deletion.promise);
    const command = state().writeCommands.find(
      ({ intent }) => intent.kind === "delete-artifact",
    );
    if (command === undefined) throw new Error("expected the Delete to queue");
    act(() => deliverWholeListRemoval(task, title));
    await act(() =>
      storeReaches((current) =>
        Object.hasOwn(current.deletedArtifacts.byId, ARTIFACT_ID),
      ),
    );
    const outcome = state().waitForWriteCommand(command.commandId);
    await act(async () => {
      acknowledge();
      await outcome;
    });
    await expect(outcome).resolves.toMatchObject({ state: "committed" });
    expect(
      state().writeCommands.find(({ commandId }) => commandId === renameId)
        ?.state,
    ).toBe("committed");
    expect(
      deriveEpicWriteCommandAlert(
        summarizeEpicWriteCommands(state().writeCommands),
      ),
    ).toBeNull();
  },
);

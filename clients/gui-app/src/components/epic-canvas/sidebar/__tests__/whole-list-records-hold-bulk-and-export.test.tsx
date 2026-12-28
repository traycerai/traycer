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
} from "./whole-list-records-hold-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AUTHENTICATED_USER_FIXTURE_ID as USER_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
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
    it("keeps the bulk selection and confirms after membership recovers", async () => {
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
      expect(count.textContent).toBe("1 selected");
      fireEvent.click(
        screen.getByRole("button", { name: "Delete 1 selected artifact" }),
      );
      const dialog = await screen.findByRole("dialog");

      const recover = await hold(task);

      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(screen.getByTestId("epic-sidebar-artifact-selection-count")).toBe(
        count,
      );
      expect(count.textContent).toBe("1 selected");
      const confirm = within(dialog).getByRole<HTMLButtonElement>("button", {
        name: "Delete",
      });
      expect(confirm.disabled).toBe(true);
      fireEvent.click(confirm);
      expect(queuedWrites()).toBe("[]");

      await recover();
      await waitFor(() => expect(confirm.disabled).toBe(false));
      fireEvent.click(confirm);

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

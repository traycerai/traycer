/**
 * A task-title rename still waiting for its answer when its session goes away.
 * The registry, the session's write queue and the settlement are real; only the
 * two toast surfaces are spies.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleEpicTitleWrite } from "@/lib/epic-title-write-settlement";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  openLoadedEpicSessionAtHost,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import { EpicSessionEndedError } from "@/stores/epics/open-epic/store";
import { registerEditableEpicSession } from "@/stores/epics/open-epic/test-support/editable-epic-session-fixture";

const EPIC_ID = "epic-title-settlement-session-swap";

const { toastNotice, renameFailure } = vi.hoisted(() => ({
  toastNotice: vi.fn<(message: string, data: unknown) => void>(),
  renameFailure: vi.fn<(message: string) => void>(),
}));
vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return { ...actual, toast: Object.assign(toastNotice, actual.toast) };
});
vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: renameFailure,
}));

/** The notice for a write whose answer never came back. */
const NO_REPLY_NOTICE =
  "No reply came back from the Traycer host, so this may or may not have gone through.";

/**
 * A mounted session with a title rename queued and never answered, as when
 * the computer cannot be reached, and the settlement waiting on it.
 */
async function renameWithoutAnswer() {
  const { handle } = registerEditableEpicSession({
    epicId: EPIC_ID,
    title: "Synthetic task",
    userId: null,
    hostId: "test-host",
    writes: [],
    deferWriteCompletion: true,
  });
  const state = handle.store.getState();
  const submission = state.submitWriteCommand({
    kind: "update-epic-title",
    title: "Renamed task",
    updatedAt: 1,
  });
  if (submission === "busy") throw new Error("the rename was not queued");
  const commandId = await submission;
  if (commandId === null) throw new Error("the rename was refused");
  settleEpicTitleWrite(state.waitForWriteCommand(commandId), {
    onCommitted: () => undefined,
    source: "Epic tabs",
    handle,
  });
  return {
    handle,
    /** Settles once the session has ended the rename's wait. */
    waitEnded: async () => {
      await expect(
        handle.store.getState().waitForWriteCommand(commandId),
      ).rejects.toBeInstanceOf(EpicSessionEndedError);
    },
  };
}

describe("a task-title rename still pending when its session goes away", () => {
  beforeEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    toastNotice.mockClear();
    renameFailure.mockClear();
  });

  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    vi.restoreAllMocks();
  });

  it("tells the person it may or may not have gone through when the task moved to another computer", async () => {
    const { handle, waitEnded } = await renameWithoutAnswer();
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, "other-host");

    replaceMountedEpicSession(handle, successor);
    await waitEnded();

    expect({
      notices: toastNotice.mock.calls.map(([message]) => message),
      renameFailures: renameFailure.mock.calls,
    }).toEqual({ notices: [NO_REPLY_NOTICE], renameFailures: [] });
  });

  it("says nothing when the tab is closed and no session is mounted for the task", async () => {
    const { waitEnded } = await renameWithoutAnswer();

    __getOpenEpicRegistryForTests().release(EPIC_ID, "discard", null);
    await waitEnded();

    expect({
      mounted: __getOpenEpicRegistryForTests().peek(EPIC_ID),
      notices: toastNotice.mock.calls,
      renameFailures: renameFailure.mock.calls,
    }).toEqual({ mounted: null, notices: [], renameFailures: [] });
  });
});

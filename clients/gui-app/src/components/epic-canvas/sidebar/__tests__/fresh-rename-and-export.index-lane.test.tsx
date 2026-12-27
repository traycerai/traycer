import {
  bindSidebarDrag,
  sidebarDragHolds,
} from "@/components/epic-canvas/dnd/sidebar-index-drag";
/**
 * The desktop row's inline rename and nested export across a loss of the
 * index's standing: each waits until the row it was opened on is confirmed
 * again, and stops if that row is no longer the same artifact. The real
 * Artifacts section on a task read through the index lane.
 */
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  holdRenames,
  isDisabled,
  loseStanding,
  pickRowMenuItem,
  regainStanding,
  type RenameComputer,
  renderArtifactsSection,
  resetArtifactsSectionStores,
  rowEntry,
  summaryOfRows,
} from "@/components/epic-canvas/sidebar/test-support/index-lane-artifacts-section";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import {
  createFakeIndexExportStreamClient,
  endFrame,
  entryFrame,
  type FakeIndexExportStreamClient,
} from "@/lib/host/test-support/fake-index-export-stream-client";
import { confirmedLevelArtifact } from "@/stores/epics/artifact-index/artifact-index-store";
import { listedArtifactsOf } from "@/lib/registries/artifact-record-port";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { handleStreamClients } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const toasts = vi.hoisted(() => ({ messages: [] as string[] }));
const saves = vi.hoisted(() => ({
  files: [] as { readonly name: string; readonly bytes: ArrayBuffer }[],
}));
vi.mock("@/hooks/files/use-file-save-host", () => ({
  useFileSaveHost: () => ({
    saveFile: (file: { name: string; bytes: ArrayBuffer }) => {
      saves.files.push(file);
      return Promise.resolve({ name: file.name, path: null });
    },
  }),
}));
vi.mock("@/lib/files/saved-file-toast", () => ({
  toastSavedFile: () => undefined,
}));
vi.mock("sonner", () => {
  const record = (message: unknown): string => {
    if (typeof message === "string") toasts.messages.push(message);
    return "toast";
  };
  return {
    toast: Object.assign(record, {
      error: record,
      message: record,
      warning: record,
      info: record,
      success: record,
      dismiss: () => undefined,
    }),
  };
});
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  // The export reads from the computer the task's client addresses.
  useEffectiveHostId: () => mockLocalHostEntry.hostId,
  useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
}));

const EPIC_ID = "epic-fresh-rename-export";
const TAB_ID = "tab-fresh-rename-export";

let rig: IndexLaneRig;
let exportStream: FakeIndexExportStreamClient;

let openTask: OpenEpicStoreHandle | null = null;

function keepTask(task: OpenEpicStoreHandle | null): void {
  openTask = task;
  if (task !== null) handleStreamClients.set(task, exportStream.stream);
}

function renderSection(): void {
  renderArtifactsSection({
    rig,
    epicId: EPIC_ID,
    tabId: TAB_ID,
    onTask: keepTask,
  });
}

function indexSession() {
  const { artifactIndexDisplaySession } =
    getEpicSessionController().readTabSnapshot(EPIC_ID, TAB_ID);
  if (artifactIndexDisplaySession === null)
    throw new Error("expected the index session");
  return artifactIndexDisplaySession;
}

/** The index stands again, and the lane holds before the row is answered. */
function standWithoutAnswers(): void {
  act(() => {
    rig.lane.setIndexConfirmed(true);
    rig.lane.session.hold();
  });
}

async function answerRows(): Promise<void> {
  act(() => rig.lane.session.resume());
  await waitFor(() =>
    expect(indexSession().pinAnswerConfirmed("a-1")).toBe(true),
  );
}

function writeStates(): string[] {
  return (
    openTask?.store.getState().writeCommands.map((command) => command.state) ??
    []
  );
}

async function settled(): Promise<void> {
  await waitFor(() => expect(writeStates()).not.toContain("pending"));
  await act(() => Promise.resolve());
}

beforeEach(() => {
  resetArtifactsSectionStores(TAB_ID);
  saves.files.length = 0;
  toasts.messages.length = 0;
  openTask = null;
  // A queued write goes out only under the account that queued it.
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      userName: AUTHENTICATED_USER_FIXTURE_ID,
      email: AUTHENTICATED_USER_FIXTURE_ID,
    },
    contextMetadata: {
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      username: AUTHENTICATED_USER_FIXTURE_ID,
    },
  });
  exportStream = createFakeIndexExportStreamClient();
  exportStream.serveBodies((body) =>
    body.emitDoc(`Body of ${body.artifactId}`),
  );
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
    "epic.index.deleteSubtree",
    "epic.deleteArtifact",
    "epic.renameArtifact",
  ]);
  rig.lane.upsert(["a-1", "a-2", "a-3"].map((id) => rowEntry(id, 1)));
  rig.questions.answer("summarizeSubtrees", (request) =>
    summaryOfRows(rig, request, "r1", 1),
  );
});

afterEach(() => {
  resetNegotiatedManifests();
  cleanup();
  disposeIndexLaneRig();
  vi.useRealTimers();
  vi.restoreAllMocks();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("an artifact row's inline rename across a loss of the index's standing", () => {
  it("refuses a queued Rename after a present level names a replacement while the pin is silent", async () => {
    const computer = holdRenames();
    renderSection();
    await screen.findByText("Spec one");
    const lane = rig.lane.session;
    const deliver = lane.deliver.bind(lane);
    vi.spyOn(lane, "deliver").mockImplementation((frame) => {
      if (frame.kind !== "pins") deliver(frame);
    });

    await pickRowMenuItem("Spec one", "epic-sidebar-rename-a-1");
    const input = await screen.findByRole("textbox", {
      name: "Rename Spec one",
    });
    fireEvent.change(input, { target: { value: "Local draft" } });
    const session = indexSession();
    expect(session.pinAnswerConfirmed("a-1")).toBe(false);
    expect(
      confirmedLevelArtifact(session.store.getState(), "a-1")?.createdAt,
    ).toBe(1);

    if (openTask === null)
      throw new Error("the section did not mount its task");
    const task = openTask;
    const first = { epicId: EPIC_ID, artifactId: "a-2", title: "Other" };
    act(() => {
      void task.store.getState().enqueueWriteCommand({
        kind: "rename-artifact",
        artifactId: first.artifactId,
        title: first.title,
      });
    });
    await waitFor(() => expect(computer.sent).toEqual([first]));
    pressEnter(input);
    await waitFor(() => expect(writeStates()).toEqual(["pending", "pending"]));

    act(() => {
      rig.lane.remove([markerOf("a-1")]);
      rig.lane.upsert([rowEntry("a-1", 2)]);
    });
    await waitFor(() =>
      expect(
        confirmedLevelArtifact(session.store.getState(), "a-1")?.createdAt,
      ).toBe(2),
    );
    expect(session.pinAnswerConfirmed("a-1")).toBe(false);
    expect(computer.sent).toEqual([first]);

    act(() => computer.reply("updated"));
    await waitFor(() =>
      expect(writeStates()[1] !== "pending" || computer.sent.length > 1).toBe(
        true,
      ),
    );
    expect(computer.sent).toEqual([first]);
  });

  it("does not rename a known replacement from the sidebar row retained after a hold", async () => {
    const computer = holdRenames();
    renderSection();
    await screen.findByText("Spec one");
    const session = indexSession();
    act(() => {
      session.acquirePin("a-1", "row");
    });
    await waitFor(() => expect(session.pinAnswerConfirmed("a-1")).toBe(true));
    const lane = rig.lane.session;
    const deliver = lane.deliver.bind(lane);
    const cues: Parameters<typeof deliver>[0][] = [];
    vi.spyOn(lane, "deliver").mockImplementation((frame) => {
      if (frame.kind === "levelsChanged") cues.push(frame);
      else deliver(frame);
    });
    loseStanding(rig);
    act(() => {
      rig.lane.remove([markerOf("a-1")]);
      rig.lane.upsert([
        entryOf("a-1", { kind: "spec", title: "Replacement", createdAt: 2 }),
      ]);
    });
    regainStanding(rig);
    await waitFor(() => expect(session.pinAnswerConfirmed("a-1")).toBe(true));
    expect(cues.length).toBeGreaterThan(0);
    expect(
      listedArtifactsOf(session.store.getState(), "a-1").map(
        (a) => a.createdAt,
      ),
    ).toEqual([1]);
    expect(session.store.getState().pins["a-1"]?.answer).toMatchObject({
      state: "live",
      row: { artifact: { createdAt: 2, title: "Replacement" } },
    });
    await screen.findByText("Spec one");

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Artifact actions for Spec one" }),
      { button: 0 },
    );
    const rename = await screen.findByTestId("epic-sidebar-rename-a-1");
    expect(isDisabled(rename)).toBe(true);
    expect(
      screen.queryByRole("textbox", { name: "Rename Spec one" }),
    ).toBeNull();
    expect(computer.sent).toEqual([]);
  });

  it("does not cancel sidebar Move admission on a negative pin from before a hold", async () => {
    renderSection();
    await screen.findByText("Spec one");
    const session = indexSession();
    act(() => {
      session.acquirePin("a-1", "row");
    });
    await waitFor(() => expect(session.pinAnswerConfirmed("a-1")).toBe(true));
    const lane = rig.lane.session;
    const deliver = lane.deliver.bind(lane);
    const delayed: Parameters<typeof deliver>[0][] = [];
    let delayPins = false;
    vi.spyOn(lane, "deliver").mockImplementation((frame) => {
      if (frame.kind === "levelsChanged") return;
      if (frame.kind === "pins" && delayPins) delayed.push(frame);
      else deliver(frame);
    });
    act(() => rig.lane.remove([markerOf("a-1")]));
    expect(session.pinAnswerConfirmed("a-1")).toBe(true);
    expect(session.store.getState().pins["a-1"]?.answer?.state).toBe("deleted");

    loseStanding(rig);
    delayPins = true;
    act(() => rig.lane.upsert([rowEntry("a-1", 1)]));
    regainStanding(rig);
    await waitFor(() => expect(delayed.length).toBeGreaterThan(0));
    expect(session.store.getState().indexConfirmed).toBe(true);
    expect(session.pinAnswerConfirmed("a-1")).toBe(false);
    expect(session.store.getState().pins["a-1"]?.answer?.state).toBe("deleted");
    await screen.findByText("Spec one");

    const drag = { epicId: EPIC_ID, viewTabId: TAB_ID, nodeId: "a-1" };
    bindSidebarDrag(drag);
    const admittedBeforeFreshPin = sidebarDragHolds(drag);
    act(() => {
      for (const frame of delayed) deliver(frame);
    });
    expect(session.pinAnswerConfirmed("a-1")).toBe(true);
    expect(sidebarDragHolds(drag)).toBe(true);
    expect(admittedBeforeFreshPin).toBe(true);
  });

  /** What left the app: the fake computer serves no rename, so it only hears it. */
  function renamesSent(calls: readonly (readonly unknown[])[]): unknown[] {
    return calls
      .filter(([method]) => method === "epic.renameArtifact")
      .map(([, params]) => params);
  }

  async function startRename(): Promise<HTMLElement> {
    renderSection();
    await pickRowMenuItem("Spec one", "epic-sidebar-rename-a-1");
    const input = await screen.findByRole("textbox", {
      name: "Rename Spec one",
    });
    fireEvent.change(input, { target: { value: "Local draft" } });
    return input;
  }

  function pressEnter(input: HTMLElement): void {
    fireEvent.keyDown(input, { key: "Enter" });
  }

  it("keeps the draft through a hold, then renames that row once as soon as the index stands again", async () => {
    const wire = vi.spyOn(MockHostMessenger.prototype, "request");
    const input = await startRename();

    loseStanding(rig);
    pressEnter(input);
    expect(input.isConnected).toBe(true);
    expect(input).toHaveProperty("value", "Local draft");
    expect(renamesSent(wire.mock.calls)).toEqual([]);

    standWithoutAnswers();
    expect(indexSession().pinAnswerConfirmed("a-1")).toBe(false);
    pressEnter(input);

    await waitFor(() =>
      expect(renamesSent(wire.mock.calls)).toEqual([
        { epicId: EPIC_ID, artifactId: "a-1", title: "Local draft" },
      ]),
    );
  });

  /** Answers the level requests waiting on the lane, and nothing else. */
  function answerWatches(): void {
    const { session } = rig.lane;
    act(() => {
      for (const frame of session.queued.splice(0)) {
        if (frame.kind === "watch") rig.lane.answer(session, frame);
        else session.queued.push(frame);
      }
    });
  }

  it("closes as soon as a current row is another creation, with the pin still silent, and sends nothing", async () => {
    const wire = vi.spyOn(MockHostMessenger.prototype, "request");
    const input = await startRename();
    // Held past the editor, so that the pin still has an answer to come.
    act(() => {
      indexSession().acquirePin("a-1", "row");
    });

    // The row changes while the subscription is down, and the next one is
    // asked for both the level and the pin.
    act(() => rig.lane.session.drop());
    act(() => {
      rig.lane.remove([markerOf("a-1")]);
      rig.lane.upsert([rowEntry("a-1", 2)]);
    });
    rig.lane.mode = "queued";
    act(() => rig.lane.session.connect());
    await waitFor(() =>
      expect(rig.lane.session.queued.map((frame) => frame.kind)).toContain(
        "watch",
      ),
    );
    expect(input.isConnected).toBe(true);
    answerWatches();

    await waitFor(() => expect(input.isConnected).toBe(false));
    expect(
      listedArtifactsOf(indexSession().store.getState(), "a-1").map(
        (artifact) => artifact.createdAt,
      ),
    ).toEqual([2]);
    expect(indexSession().pinAnswerConfirmed("a-1")).toBe(false);
    expect(writeStates()).toEqual([]);
    expect(renamesSent(wire.mock.calls)).toEqual([]);

    rig.lane.mode = "sync";
    act(() => rig.lane.flush());
    await waitFor(() =>
      expect(indexSession().pinAnswerConfirmed("a-1")).toBe(true),
    );
    expect(screen.queryByRole("textbox", { name: /^Rename / })).toBeNull();
    expect(writeStates()).toEqual([]);
    expect(renamesSent(wire.mock.calls)).toEqual([]);
  });

  /** What a-1's pin holds and what its level lists, by creation time. */
  function createdAtOfA1(): { pin: number | null; listed: number[] } {
    const state = indexSession().store.getState();
    const answer = state.pins["a-1"]?.answer;
    return {
      pin: answer?.state === "live" ? answer.row.artifact.createdAt : null,
      listed: listedArtifactsOf(state, "a-1").map((row) => row.createdAt),
    };
  }

  const SENT = { epicId: EPIC_ID, artifactId: "a-1", title: "Local draft" };

  /**
   * a-1 replaced during a hold, its pin then hearing the earlier creation
   * last, and a draft typed on the row once the index stands and only its
   * levels are answered.
   */
  async function draftOverAStalePin(): Promise<{
    readonly computer: RenameComputer;
    readonly input: HTMLElement;
  }> {
    const computer = holdRenames();
    renderSection();
    await screen.findByText("Spec one");
    act(() => {
      indexSession().acquirePin("a-1", "row");
    });
    await waitFor(() =>
      expect(indexSession().pinAnswerConfirmed("a-1")).toBe(true),
    );
    const earlier = rig.lane.session.deliveredFrames.findLast(
      (frame) => frame.kind === "pins",
    );
    if (earlier === undefined) throw new Error("the row has no pin answer");

    loseStanding(rig);
    act(() => {
      rig.lane.remove([markerOf("a-1")]);
      rig.lane.upsert([rowEntry("a-1", 2)]);
    });
    await waitFor(() => expect(createdAtOfA1().pin).toBe(2));
    act(() => rig.lane.session.deliver(earlier));
    rig.lane.mode = "queued";
    regainStanding(rig);
    await waitFor(() =>
      expect(rig.lane.session.queued.map((frame) => frame.kind)).toEqual(
        expect.arrayContaining(["watch", "pin"]),
      ),
    );
    answerWatches();
    await waitFor(() =>
      expect(createdAtOfA1()).toEqual({ pin: 1, listed: [2] }),
    );
    expect(indexSession().pinAnswerConfirmed("a-1")).toBe(false);

    await pickRowMenuItem("Spec one", "epic-sidebar-rename-a-1");
    const input = await screen.findByRole("textbox", {
      name: "Rename Spec one",
    });
    fireEvent.change(input, { target: { value: "Local draft" } });
    return { computer, input };
  }

  it("renames a row picked over a pin that still shows its earlier creation, once, and does not reopen", async () => {
    const { computer, input } = await draftOverAStalePin();
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(computer.sent).toEqual([SENT]));
    expect(input.isConnected).toBe(false);
    expect(createdAtOfA1()).toEqual({ pin: 1, listed: [2] });
    expect(indexSession().pinAnswerConfirmed("a-1")).toBe(false);

    rig.lane.mode = "sync";
    act(() => rig.lane.flush());
    await waitFor(() =>
      expect(indexSession().pinAnswerConfirmed("a-1")).toBe(true),
    );
    act(() => computer.reply("updated"));
    await settled();

    expect(screen.queryByRole("textbox", { name: /^Rename / })).toBeNull();
    expect(computer.sent).toEqual([SENT]);
    expect(toasts.messages).toEqual([]);
  });

  it("sends that rename once when the listed creation is confirmed before the request leaves", async () => {
    const { computer, input } = await draftOverAStalePin();
    // Writes go out one at a time: an earlier one holds this one's request.
    const other = { epicId: EPIC_ID, artifactId: "a-2", title: "Other" };
    act(() => {
      void openTask?.store.getState().enqueueWriteCommand({
        kind: "rename-artifact",
        artifactId: "a-2",
        title: "Other",
      });
    });
    await waitFor(() => expect(computer.sent).toEqual([other]));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(writeStates()).toEqual(["pending", "pending"]);
    expect(indexSession().pinAnswerConfirmed("a-1")).toBe(false);

    rig.lane.mode = "sync";
    act(() => rig.lane.flush());
    await waitFor(() =>
      expect(indexSession().pinAnswerConfirmed("a-1")).toBe(true),
    );
    expect(createdAtOfA1()).toEqual({ pin: 2, listed: [2] });
    expect(computer.sent).toEqual([other]);
    act(() => computer.reply("updated"));

    await waitFor(() => expect(computer.sent).toEqual([other, SENT]));
    act(() => computer.reply("updated"));
    await settled();
    expect(screen.queryByRole("textbox", { name: /^Rename / })).toBeNull();
    expect(computer.sent).toEqual([other, SENT]);
    expect(toasts.messages).toEqual([]);
  });

  it("closes the editor and sends nothing when the same row returns under a new authority epoch", async () => {
    const wire = vi.spyOn(MockHostMessenger.prototype, "request");
    const input = await startRename();

    act(() => rig.lane.changeAuthorityEpoch("creation-c91e"));

    await waitFor(() => expect(input.isConnected).toBe(false));
    act(() => rig.serveCurrentEpoch());
    await waitFor(() =>
      expect(
        getEpicSessionController()
          .readArtifactIndexSession(EPIC_ID)
          ?.store.getState().authorityEpoch,
      ).toBe("creation-c91e"),
    );
    expect(screen.queryByRole("textbox", { name: /^Rename / })).toBeNull();
    expect(renamesSent(wire.mock.calls)).toEqual([]);
  });

  it.each([
    {
      became: "another creation",
      change: () => {
        rig.lane.remove([markerOf("a-1")]);
        rig.lane.upsert([rowEntry("a-1", 2)]);
      },
    },
    { became: "gone", change: () => rig.lane.remove([markerOf("a-1")]) },
  ])(
    "closes the editor and sends nothing when the row is $became on return",
    async ({ change }) => {
      const wire = vi.spyOn(MockHostMessenger.prototype, "request");
      const input = await startRename();
      loseStanding(rig);
      act(change);

      regainStanding(rig);

      await waitFor(() => expect(input.isConnected).toBe(false));
      expect(screen.queryByRole("textbox", { name: /^Rename / })).toBeNull();
      expect(renamesSent(wire.mock.calls)).toEqual([]);
    },
  );
});

describe("an artifact row's nested export across a change of its row", () => {
  const NESTED = "epic-sidebar-export-nested-markdown-a-1";

  async function openNestedEntry(): Promise<HTMLElement> {
    renderSection();
    fireEvent.pointerDown(
      await screen.findByRole("button", {
        name: "Artifact actions for Spec one",
      }),
      { button: 0 },
    );
    const nested = await screen.findByTestId(NESTED);
    await waitFor(() => expect(isDisabled(nested)).toBe(false));
    return nested;
  }

  function playPlan(title: string): void {
    const authorityEpoch = rig.lane.authorityEpoch;
    act(() =>
      exportStream.plans[0].play([
        entryFrame({ id: "a-1", parentId: null, title, authorityEpoch }),
        entryFrame({
          id: "c-1",
          parentId: "a-1",
          title: "Child",
          authorityEpoch,
        }),
        endFrame({ entries: 2, skipped: 0, authorityEpoch }),
      ]),
    );
  }

  it("stays disabled until the row is confirmed again, and names the archive after a rename made during the hold", async () => {
    const nested = await openNestedEntry();

    loseStanding(rig);
    expect(isDisabled(nested)).toBe(true);
    act(() =>
      rig.lane.upsert([entryOf("a-1", { kind: "spec", title: "Renamed one" })]),
    );
    standWithoutAnswers();
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));
    expect(isDisabled(nested)).toBe(true);
    fireEvent.click(nested);
    expect(exportStream.plans).toHaveLength(0);

    await answerRows();
    await waitFor(() => expect(isDisabled(nested)).toBe(false));
    fireEvent.click(nested);
    await waitFor(() => expect(exportStream.plans).toHaveLength(1));
    playPlan("Renamed one");

    await waitFor(() => expect(saves.files).toHaveLength(1));
    expect(saves.files[0].name).toMatch(/renamed.one.*\.zip$/i);
    expect(
      Object.keys(unzipSync(new Uint8Array(saves.files[0].bytes))),
    ).not.toHaveLength(0);
  });

  it("saves nothing when the row is replaced while the plan is being read", async () => {
    const nested = await openNestedEntry();
    fireEvent.click(nested);
    await waitFor(() => expect(exportStream.plans).toHaveLength(1));

    act(() => {
      rig.lane.remove([markerOf("a-1")]);
      rig.lane.upsert([rowEntry("a-1", 2)]);
    });
    playPlan("Spec one");

    await waitFor(() => expect(exportStream.plans[0].closed).toBe(true));
    await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));
    expect(saves.files).toEqual([]);
  });
});

describe("an artifact row's inline rename that the computer does not accept", () => {
  const REFUSED_NOTICE = "Couldn't rename artifact.";
  const SENT = { epicId: EPIC_ID, artifactId: "a-1", title: "Local draft" };
  /** How long a write with no answer is kept before it expires. */
  const UNANSWERED_WRITE_MS = 30_000;

  function renameBox(): HTMLElement | null {
    return screen.queryByRole("textbox", { name: /^Rename / });
  }

  /** Types a draft over Spec one, presses Enter and waits for the request. */
  async function sendDraft(sent: readonly unknown[]): Promise<void> {
    renderSection();
    await pickRowMenuItem("Spec one", "epic-sidebar-rename-a-1");
    const input = await screen.findByRole("textbox", {
      name: "Rename Spec one",
    });
    fireEvent.change(input, { target: { value: "Local draft" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(renameBox()).toBeNull();
    await waitFor(() => expect(sent).toEqual([SENT]));
  }

  it("opens again on the draft, unfocused, says so once, and sends it again", async () => {
    const computer = holdRenames();
    await sendDraft(computer.sent);
    const elsewhere = screen.getByTestId("epic-sidebar-more-artifacts");
    act(() => elsewhere.focus());

    act(() => computer.reply("refused"));

    const input = await screen.findByRole("textbox", { name: /^Rename / });
    await settled();
    expect(input).toHaveProperty("value", "Local draft");
    expect(document.activeElement).toBe(elsewhere);
    expect(toasts.messages).toEqual([REFUSED_NOTICE]);

    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(computer.sent).toEqual([SENT, SENT]));
    expect(renameBox()).toBeNull();
  });

  it("keeps a newer draft on the row when the older rename is refused", async () => {
    const computer = holdRenames();
    await sendDraft(computer.sent);
    await pickRowMenuItem("Local draft", "epic-sidebar-rename-a-1");
    const newer = await screen.findByRole("textbox", { name: /^Rename / });
    fireEvent.change(newer, { target: { value: "Newer draft" } });

    act(() => computer.reply("refused"));

    await waitFor(() => expect(toasts.messages).toEqual([REFUSED_NOTICE]));
    await settled();
    expect(screen.getByRole("textbox", { name: /^Rename / })).toBe(newer);
    expect(newer).toHaveProperty("value", "Newer draft");
  });

  it.each([
    { ended: "gone", change: () => rig.lane.remove([markerOf("a-1")]) },
    {
      ended: "another creation",
      change: () => {
        rig.lane.remove([markerOf("a-1")]);
        rig.lane.upsert([rowEntry("a-1", 2)]);
      },
    },
  ])(
    "stays closed when the row is $ended by the time it is refused",
    async ({ change }) => {
      const computer = holdRenames();
      await sendDraft(computer.sent);
      act(change);

      act(() => computer.reply("refused"));

      await settled();
      expect(renameBox()).toBeNull();
    },
  );

  it("opens nothing over the row another creation of the task holds at the same ID", async () => {
    act(() => rig.lane.changeAuthorityEpoch("creation-7f3a"));
    const computer = holdRenames();
    await sendDraft(computer.sent);

    act(() => rig.lane.changeAuthorityEpoch("creation-c91e"));
    act(() => {
      rig.lane.upsert([entryOf("a-1", { kind: "spec", title: "Winner" })]);
      rig.serveCurrentEpoch();
    });
    await screen.findByText("Winner");
    act(() => computer.reply("refused"));

    await settled();
    expect(renameBox()).toBeNull();
  });

  it("opens nothing when the same row returns under a new authority epoch before the refusal", async () => {
    const computer = holdRenames();
    await sendDraft(computer.sent);

    act(() => rig.lane.changeAuthorityEpoch("creation-c91e"));
    act(() => rig.serveCurrentEpoch());
    await screen.findByText(/^(Spec one|Local draft)$/);
    act(() => computer.reply("refused"));

    await settled();
    expect(renameBox()).toBeNull();
    expect(computer.sent).toEqual([SENT]);
  });

  it("stays closed, and reports no refusal, when the write expires without an answer", async () => {
    const computer = holdRenames();
    await sendDraft(computer.sent);
    vi.useFakeTimers({ shouldAdvanceTime: true });

    act(() => computer.reply("outcomeUnknown"));
    await act(() => vi.advanceTimersByTimeAsync(UNANSWERED_WRITE_MS));

    await settled();
    expect(writeStates()).toEqual(["superseded"]);
    expect(renameBox()).toBeNull();
    expect(toasts.messages).not.toContain(REFUSED_NOTICE);
  });

  it("stays closed and draws the new title once the rename is accepted", async () => {
    const computer = holdRenames();
    await sendDraft(computer.sent);

    act(() => {
      rig.lane.upsert([entryOf("a-1", { kind: "spec", title: "Local draft" })]);
      computer.reply("updated");
    });

    await settled();
    expect(writeStates()).toEqual(["committed"]);
    expect(await screen.findByText("Local draft")).toBeTruthy();
    expect(renameBox()).toBeNull();
  });
});

describe("an artifact row's Rename for an artifact the index answers as gone", () => {
  /** A pin's answer can reach the app before the level stops listing the row. */
  function answerUnknownAheadOfTheLevel(artifactId: string): void {
    const sent = rig.lane.session.deliveredFrames.findLast(
      (frame) =>
        frame.kind === "pins" &&
        frame.answers.some((entry) => entry.artifactId === artifactId),
    );
    if (sent?.kind !== "pins") throw new Error("the row has no pin answer");
    act(() =>
      rig.lane.session.deliver({
        ...sent,
        answers: [{ artifactId, grade: "row", answer: { state: "unknownId" } }],
      }),
    );
  }

  // A page, which has no document export to ask for its pin.
  it("is disabled while the answer is current, and enabled once it is from before a hold", async () => {
    rig.lane.upsert([entryOf("h-1", { kind: "html", title: "Lost page" })]);
    renderSection();
    fireEvent.pointerDown(
      await screen.findByRole("button", {
        name: "Artifact actions for Lost page",
      }),
      { button: 0 },
    );
    const rename = await screen.findByTestId("epic-sidebar-rename-h-1");
    await waitFor(() =>
      expect(indexSession().pinAnswerConfirmed("h-1")).toBe(true),
    );
    expect(isDisabled(rename)).toBe(false);

    answerUnknownAheadOfTheLevel("h-1");

    await waitFor(() => expect(isDisabled(rename)).toBe(true));
    expect(rename.isConnected).toBe(true);

    loseStanding(rig);
    standWithoutAnswers();

    expect(indexSession().pinAnswerConfirmed("h-1")).toBe(false);
    await waitFor(() =>
      expect(isDisabled(screen.getByTestId("epic-sidebar-rename-h-1"))).toBe(
        false,
      ),
    );
  });
});

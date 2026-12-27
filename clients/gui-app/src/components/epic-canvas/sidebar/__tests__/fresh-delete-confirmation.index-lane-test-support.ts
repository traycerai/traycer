/**
 * A Delete confirmation that outlives the index's standing: while the index is
 * held it stays drawn and disabled, and once it stands again it is a fresh
 * opening, confirmed from a new read. Both the row's dialog and the
 * selection's are opened from the real Artifacts section on a task read
 * through the index lane.
 */
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  isDisabled,
  NO_DESCENDANTS,
  renderArtifactsSection,
  resetArtifactsSectionStores,
  rowEntry,
  summaryOfRows,
} from "@/components/epic-canvas/sidebar/test-support/index-lane-artifacts-section";
import { twoTabArtifactTiles } from "@/components/epic-canvas/sidebar/test-support/open-artifact-tiles-in-two-tabs";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";
import type { EpicIndexSummarizeSubtreesRequest } from "@traycer/protocol/host/epic/index-questions";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const toasts = vi.hoisted(() => ({ messages: [] as string[] }));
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
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

const EPIC_ID = "epic-fresh-delete";
const TAB_ID = "tab-fresh-delete";
const tiles = twoTabArtifactTiles(EPIC_ID, TAB_ID, "tab-fresh-delete-other");

/** What a computer that serves the checked delete negotiated. */
const CHECKED_COMPUTER = ["epic.index.deleteSubtree", "epic.deleteArtifact"];
/** What a computer that serves only the unchecked delete negotiated. */
const LEGACY_COMPUTER = ["epic.deleteArtifact"];

const DELETE_OK = {
  outcome: "deleted",
  descendantsByKind: NO_DESCENDANTS,
} as const;
let rig: IndexLaneRig;
let task: OpenEpicStoreHandle | null = null;
/** What the next summary says: each read can give other counts and tokens. */
const computer = { read: "r1", tickets: 2 };

function summaryOf(request: EpicIndexSummarizeSubtreesRequest) {
  return summaryOfRows(rig, request, computer.read, computer.tickets);
}

/** The same summary from a computer that has already seen `gone` deleted. */
function summaryWithout(
  request: EpicIndexSummarizeSubtreesRequest,
  gone: readonly string[],
) {
  const { include } = request.selection;
  const live = {
    ...request,
    selection: {
      ...request.selection,
      include: include.filter((id) => !gone.includes(id)),
    },
  };
  return { ...summaryOf(live), notLive: [...gone] };
}

/** The task's own store, for the access the person holds on it. */
function keepTask(handle: OpenEpicStoreHandle | null): void {
  task = handle;
}

function setRole(role: "editor" | null): void {
  const handle = task;
  if (handle === null) throw new Error("the task has not opened");
  act(() =>
    handle.store.setState({
      permissionRole: role,
      confirmedPermissionRole: role,
    }),
  );
}

function renderSection(): void {
  renderArtifactsSection({
    rig,
    epicId: EPIC_ID,
    tabId: TAB_ID,
    onTask: keepTask,
  });
}

function dialog(): HTMLElement {
  return screen.getByRole("dialog");
}

function confirmButton(): HTMLElement {
  return within(dialog()).getByTestId("confirm-action");
}

async function confirmEnabled(): Promise<HTMLElement> {
  await waitFor(() => expect(isDisabled(confirmButton())).toBe(false));
  return confirmButton();
}

/** The index stands again, and the lane holds back every pin answer. */
function regainStandingWithPinsWithheld(): void {
  act(() => {
    rig.lane.setIndexConfirmed(true);
    rig.lane.session.hold();
  });
}

function indexSession(): ArtifactIndexSession {
  const { artifactIndexDisplaySession: session } =
    getEpicSessionController().readTabSnapshot(EPIC_ID, TAB_ID);
  if (session === null) throw new Error("expected the index session");
  return session;
}

function pinAnswered(id: string): boolean {
  return indexSession().pinAnswerConfirmed(id);
}

function shows(text: RegExp): boolean {
  return within(dialog()).queryByText(text) !== null;
}

function deleteRequests() {
  return rig.questions.requests("deleteSubtree");
}

function legacyRequests() {
  return rig.questions.requests("deleteArtifact");
}

function sentTokens(): string[] {
  return deleteRequests().map((request) => request.subtreeToken);
}

function sentIds(): string[] {
  return deleteRequests().map((request) => request.artifactId);
}

function legacyIds(): string[] {
  return legacyRequests().map((request) => request.artifactId);
}

function expectNothingSent(): void {
  expect(deleteRequests()).toEqual([]);
  expect(legacyRequests()).toEqual([]);
}

function isPicked(id: string): boolean {
  const box = screen.getByTestId(`epic-sidebar-select-${id}`);
  if (!(box instanceof HTMLInputElement)) throw new Error("not a checkbox");
  return box.checked;
}

async function enterSelectionMode(): Promise<void> {
  renderSection();
  await screen.findByTestId("epic-sidebar-more-artifacts");
  await startSelecting();
}

async function startSelecting(): Promise<void> {
  act(() => {
    usePanelHeaderMenuStore
      .getState()
      .setMenuOpen(TAB_ID, "artifacts", "more", true);
  });
  fireEvent.click(await screen.findByText("Select artifacts"));
}

async function toggleAndPressDelete(ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    fireEvent.click(await screen.findByTestId(`epic-sidebar-select-${id}`));
  }
  fireEvent.click(screen.getByTestId("epic-sidebar-delete-selected-artifacts"));
  await screen.findByRole("dialog");
}

async function openBulkDialog(ids: readonly string[]): Promise<void> {
  await enterSelectionMode();
  await toggleAndPressDelete(ids);
}

async function expandRow(id: string): Promise<void> {
  const row = await screen.findByTestId(`epic-sidebar-item-${id}`);
  const chevron = row.querySelector<HTMLElement>("span.cursor-pointer");
  if (chevron === null) throw new Error("the row has no expansion control");
  fireEvent.click(chevron);
}

beforeEach(() => {
  resetArtifactsSectionStores(TAB_ID);
  toasts.messages.length = 0;
  task = null;
  computer.read = "r1";
  computer.tickets = 2;
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, CHECKED_COMPUTER);
  rig.lane.upsert(["a-1", "a-2", "a-3"].map((id) => rowEntry(id, 1)));
  rig.questions.answer("summarizeSubtrees", summaryOf);
  rig.questions.answer("deleteSubtree", DELETE_OK);
  rig.questions.answer("deleteArtifact", { deleted: true });
});

afterEach(() => {
  resetNegotiatedManifests();
  cleanup();
  disposeIndexLaneRig();
  vi.restoreAllMocks();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

export {
  confirmEnabled,
  shows,
  rig,
  confirmButton,
  expectNothingSent,
  computer,
  summaryOf,
  sentTokens,
  CHECKED_COMPUTER,
  LEGACY_COMPUTER,
  legacyIds,
  regainStandingWithPinsWithheld,
  pinAnswered,
  summaryWithout,
  dialog,
  tiles,
  DELETE_OK,
  toasts,
  deleteRequests,
  setRole,
  startSelecting,
  toggleAndPressDelete,
  renderSection,
  enterSelectionMode,
  expandRow,
  indexSession,
  openBulkDialog,
  sentIds,
  TAB_ID,
  EPIC_ID,
  isPicked,
  legacyRequests,
};

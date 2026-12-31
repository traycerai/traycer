/**
 * Every control that adds an artifact to a task read through its index lane,
 * across a hold of that index and of the task's status under one epoch: it
 * stays drawn and disabled, an open menu included, and works again after.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SwitcherArtifactsList } from "@/components/epic-canvas/mobile/switcher-artifacts-list";
import { EpicLeftPanelLoneSection } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { CreateArtifactRequest } from "@traycer/protocol/host/epic/unary-schemas";
import type { LaneSessionDriver } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const lanes = vi.hoisted(() => ({
  drivers: [] as LaneSessionDriver[],
  creates: [] as CreateArtifactRequest[],
}));
vi.mock(
  "@/stores/epics/open-epic/test-support/lane-session-fixture",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/stores/epics/open-epic/test-support/lane-session-fixture")
      >();
    return {
      ...actual,
      createLaneSessionDriver: (
        options: Parameters<typeof actual.createLaneSessionDriver>[0],
      ) => {
        const driver = actual.createLaneSessionDriver(options);
        lanes.drivers.push(driver);
        return driver;
      },
    };
  },
);
vi.mock("@/hooks/epic/use-epic-node-mutations", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-node-mutations")
    >();
  const send = (request: CreateArtifactRequest) => {
    lanes.creates.push(request);
  };
  return {
    ...actual,
    useEpicCreateArtifact: () => ({
      isPending: false,
      mutate: send,
      mutateAsync: (request: CreateArtifactRequest) => {
        send(request);
        return new Promise(() => undefined);
      },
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

const EPIC_ID = "epic-held-add";
const TAB_ID = "tab-held-add";

let rig: IndexLaneRig & { serveCurrentEpoch(): void };

function WhenTaskOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function renderDesktop(): void {
  render(
    <SnapshotLoadingProvider
      value={{ snapshotLoaded: true, snapshotFetchError: null }}
    >
      <EpicLeftPanelLoneSection
        epicId={EPIC_ID}
        tabId={TAB_ID}
        panelId="artifacts"
      />
    </SnapshotLoadingProvider>,
    { wrapper: rig.Wrapper },
  );
}

function renderPhone(): void {
  render(
    <WhenTaskOpen>
      <SwitcherArtifactsList
        epicId={EPIC_ID}
        tabId={TAB_ID}
        onClose={() => undefined}
      />
    </WhenTaskOpen>,
    { wrapper: rig.Wrapper },
  );
}

function isDisabled(element: HTMLElement): boolean {
  return (
    element.hasAttribute("disabled") ||
    element.getAttribute("aria-disabled") === "true"
  );
}

function indexStands(): boolean {
  return getEpicSessionController().readArtifactIndexSession(EPIC_ID) !== null;
}

/** The two ways the task stops standing without leaving its epoch. */
const HOLDS = [
  {
    hold: "its index is held",
    begin: () => rig.lane.setIndexConfirmed(false),
    end: () => rig.lane.setIndexConfirmed(true),
  },
  {
    hold: "its status is held",
    begin: () =>
      lanes.drivers
        .at(-1)
        ?.statusCallbacks()
        .onConnectionStatus("reconnecting", null, null, "held"),
    end: () => rig.serveCurrentEpoch(),
  },
];

const CONTROLS = [
  {
    control: "a row's Add child",
    show: renderDesktop,
    trigger: "epic-sidebar-add-a-1",
    item: "epic-sidebar-add-spec-a-1",
    parentId: "a-1",
  },
  {
    control: "the panel's Add artifact",
    show: renderDesktop,
    trigger: "epic-sidebar-add-artifact-root",
    item: "epic-sidebar-add-artifact-root-spec",
    parentId: null,
  },
  {
    control: "the phone's New artifact",
    show: renderPhone,
    trigger: "switcher-new-artifact",
    item: "switcher-new-artifact-spec",
    parentId: null,
  },
];

const CASES = CONTROLS.flatMap((control) =>
  HOLDS.map((hold) => ({ ...control, ...hold })),
);

beforeEach(() => {
  lanes.drivers = [];
  lanes.creates = [];
  window.innerWidth = 1024;
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  usePanelHeaderMenuStore.setState(
    usePanelHeaderMenuStore.getInitialState(),
    true,
  );
  useLeftPanelStore.getState().setActivePanelId(TAB_ID, "artifacts");
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  // A loose file takes no children, so its row has no Add child.
  const entry = entryOf("a-1", {});
  rig.lane.upsert([
    { ...entry, artifact: { ...entry.artifact, layout: "folder" } },
  ]);
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
});

describe("adding an artifact while a paged task does not stand", () => {
  it.each(CASES)(
    "keeps the open menu of $control drawn with its items disabled while $hold, and creates once it stands again",
    async ({ show, trigger, item, parentId, begin, end }) => {
      show();
      fireEvent.pointerDown(await screen.findByTestId(trigger), { button: 0 });
      const open = await screen.findByTestId(item);
      expect(isDisabled(open)).toBe(false);

      act(() => begin());
      await waitFor(() => expect(indexStands()).toBe(false));

      expect(screen.getByTestId(item)).toBe(open);
      expect(isDisabled(open)).toBe(true);
      fireEvent.click(open);
      expect(lanes.creates).toEqual([]);

      act(() => end());
      await waitFor(() => expect(indexStands()).toBe(true));
      await waitFor(() => expect(isDisabled(open)).toBe(false));
      expect(screen.getByTestId(item)).toBe(open);
      fireEvent.click(open);
      expect(lanes.creates).toEqual([
        expect.objectContaining({ parentId, artifactType: "spec" }),
      ]);
    },
  );

  it.each(CASES)(
    "keeps $control drawn and disabled while $hold, and opens no menu by itself after",
    async ({ show, trigger, item, begin, end }) => {
      show();
      expect(isDisabled(await screen.findByTestId(trigger))).toBe(false);

      act(() => begin());
      await waitFor(() => expect(indexStands()).toBe(false));

      const held = screen.getByTestId(trigger);
      expect(isDisabled(held)).toBe(true);
      fireEvent.pointerDown(held, { button: 0 });
      expect(screen.queryByTestId(item)).toBeNull();

      act(() => end());
      await waitFor(() =>
        expect(isDisabled(screen.getByTestId(trigger))).toBe(false),
      );
      expect(screen.queryByTestId(item)).toBeNull();
    },
  );

  it.each(CASES)(
    "gives focus back to $control when its open menu is closed while $hold, and keeps it there after",
    async ({ show, trigger, item, begin, end }) => {
      show();
      fireEvent.pointerDown(await screen.findByTestId(trigger), { button: 0 });
      const open = await screen.findByTestId(item);
      act(() => begin());
      await waitFor(() => expect(isDisabled(open)).toBe(true));

      fireEvent.keyDown(open, { key: "Escape" });

      await waitFor(() => expect(screen.queryByTestId(item)).toBeNull());
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByTestId(trigger)),
      );
      const held = screen.getByTestId(trigger);
      expect(isDisabled(held)).toBe(true);
      fireEvent.pointerDown(held, { button: 0 });
      expect(screen.queryByTestId(item)).toBeNull();

      act(() => end());
      await waitFor(() =>
        expect(isDisabled(screen.getByTestId(trigger))).toBe(false),
      );
      expect(document.activeElement).toBe(screen.getByTestId(trigger));
    },
  );
});

it("retires the old root Add menu when the index authority changes", async () => {
  renderDesktop();
  const trigger = "epic-sidebar-add-artifact-root";
  const item = "epic-sidebar-add-artifact-root-spec";
  fireEvent.pointerDown(await screen.findByTestId(trigger), { button: 0 });
  expect(isDisabled(await screen.findByTestId(item))).toBe(false);

  act(() => {
    rig.lane.setIndexConfirmed(false);
    rig.lane.changeAuthorityEpoch("epoch-2");
  });
  await waitFor(() => expect(screen.queryByTestId(trigger)).toBeNull());
  expect(screen.queryByTestId(item)).toBeNull();
  expect(usePanelHeaderMenuStore.getState().openBySurfaceKey).toEqual({});

  act(() => {
    rig.serveCurrentEpoch();
    rig.lane.setIndexConfirmed(true);
  });
  await waitFor(() => expect(indexStands()).toBe(true));
  const nextTrigger = await screen.findByTestId(trigger);
  expect(isDisabled(nextTrigger)).toBe(false);
  expect(screen.queryByTestId(item)).toBeNull();
  expect(lanes.creates).toEqual([]);

  fireEvent.pointerDown(nextTrigger, { button: 0 });
  fireEvent.click(await screen.findByTestId(item));
  expect(lanes.creates).toEqual([
    expect.objectContaining({ parentId: null, artifactType: "spec" }),
  ]);
});

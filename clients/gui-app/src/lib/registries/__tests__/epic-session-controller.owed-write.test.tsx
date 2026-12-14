/**
 * `holdOwedWrite`: work the app still owes an epic's session (an artifact
 * image no server has committed) demands the session's residency as a pane
 * does, with no surface mounted.
 */
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import {
  getEpicSessionController,
  installEpicSessionControllerEnvironment,
} from "@/lib/registries/epic-session-controller";
import { TaskAdmission } from "@/lib/registries/task-presentation";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { createStreamProxyHost } from "@traycer-clients/shared/replica-runtime/worker/stream-proxy-host";
import { openViewRequestSchema } from "@traycer/protocol/host/open-view";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const EPIC_ID = "epic-owed-write";
const TAB_ID = "tab-owed-write";

beforeEach(() => {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  resetFakeDurableStreamTransports();
  installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
  mountTestSelectionAuthority({
    hosts: [
      { hostId: "host-a", kind: "remote", teamOwned: false, route: "relay" },
    ],
    savedPick: "host-a",
    readyComputers: ["host-a"],
    pool: "disabled",
  });
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __resetEpicParkingForTests();
  useSelectionAuthorityStore.getState().reset();
});

describe("EpicSessionController.holdOwedWrite", () => {
  it("wakes a named tab that has no surface and holds its demand, and releasing it settles the entry back", () => {
    const controller = getEpicSessionController();
    openTestEpicTab(TAB_ID, EPIC_ID, "My real title");
    __syncEpicParkingOpenTabsForTests();
    expect(controller.readEntryStatusForTests(EPIC_ID)).toMatchObject({
      hasSession: false,
      suspended: true,
      demandHeld: false,
    });

    const release = controller.holdOwedWrite(EPIC_ID);

    expect(controller.readEntryStatusForTests(EPIC_ID)).toMatchObject({
      hasSession: true,
      suspended: false,
      demandHeld: true,
    });
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();

    release();

    expect(controller.readEntryStatusForTests(EPIC_ID)).toMatchObject({
      suspended: true,
      demandHeld: false,
    });
    // The demand unit is handed back, not the session itself.
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
  });

  it("keeps the demand until the last of two holds is released", () => {
    const controller = getEpicSessionController();
    openTestEpicTab(TAB_ID, EPIC_ID, "My real title");
    __syncEpicParkingOpenTabsForTests();

    const first = controller.holdOwedWrite(EPIC_ID);
    const second = controller.holdOwedWrite(EPIC_ID);
    first();
    first();
    expect(controller.readEntryStatusForTests(EPIC_ID)?.demandHeld).toBe(true);

    second();
    expect(controller.readEntryStatusForTests(EPIC_ID)?.demandHeld).toBe(false);
  });
});

function observeTaskAdmissions() {
  const clients: FakeStreamClient[] = [];
  installEpicSessionControllerEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    taskAdmission: TaskAdmission,
    openTransport: () => {
      const client = new FakeStreamClient(true);
      clients.push(client);
      const close = () => client.close();
      return { wsStreamClient: client, close, closeWithReason: close };
    },
  });
  return clients;
}

describe("task presentation residency", () => {
  it("rebinds an owed worker opened before selection and releases its last hidden lanes", () => {
    const [client, controller, release] = openHiddenWorker();
    const proxy = createStreamProxyHost(
      client,
      () => undefined,
      (reason) => {
        throw new Error(reason);
      },
    );
    const index = client.sessions.length;
    proxy.handle({
      kind: "stream/open",
      open: {
        streamId: 1,
        method: "epic.state.subscribe",
        params: { epicId: EPIC_ID, resume: null },
        withParamsProvider: true,
      },
    });
    proxy.handle({
      kind: "stream/open",
      open: {
        streamId: 2,
        method: "epic.status.subscribe",
        params: { epicId: EPIC_ID },
        withParamsProvider: false,
      },
    });
    const prior = client.sessions.slice(index);
    expect(prior).toHaveLength(2);
    expect(proxy.openCount()).toBe(2);
    const detach = controller.attachSurface(EPIC_ID, TAB_ID);
    try {
      const control = client.sessions[index + 2];
      expect(client.subscribes[index + 2].method).toBe("epic.openView");
      control.negotiatedSchemaVersion = { major: 1, minor: 0 };
      const binding = { attemptId: "returned-task", viewId: "selected-task" };
      control.emit(
        {
          kind: "reserved",
          hasBinaryPayload: false,
          binding,
          subscriberId: "task-subscriber",
          readId: null,
          preview: null,
        },
        null,
      );
      control.emit(
        {
          kind: "granted",
          hasBinaryPayload: false,
          binding,
          sequence: 0,
          remainingMs: 10_000,
          canDraft: false,
          home: { kind: "local", hostId: "host-a", generation: 1 },
          environmentId: null,
        },
        null,
      );
      expect(prior.every((session) => session.closed)).toBe(true);
      expect(client.subscribesAtVersion.slice(-2)).toMatchObject([
        {
          method: "epic.state.subscribe",
          params: { epicId: EPIC_ID, opening: binding, resume: null },
        },
        {
          method: "epic.status.subscribe",
          params: { epicId: EPIC_ID, opening: binding },
        },
      ]);
      expect(proxy.openCount()).toBe(2);
      expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).handle).toBeNull();
      detach();
      expect(control.closed).toBe(true);
      expect(proxy.openCount()).toBe(2);
      release();
      expect(proxy.openCount()).toBe(0);
    } finally {
      detach();
      release();
      proxy.dispose();
    }
  });

  it("keeps only the selected admission across 21 retained tabs, Retry and page hide", () => {
    const clients = observeTaskAdmissions();
    const controller = getEpicSessionController();
    const tabs = Array.from({ length: 21 }, (_, index) => ({
      tabId: `tab-${index}`,
      epicId: `epic-${index}`,
    }));
    for (const { tabId, epicId } of tabs)
      openTestEpicTab(tabId, epicId, "Named task");
    expect(clients).toHaveLength(0);
    const active = () =>
      clients.flatMap((client) =>
        client.sessions.filter((session) => !session.closed),
      );
    const generations = new Set<number>();
    const checkSelected = (epicId: string, count: number) => {
      expect(clients).toHaveLength(count);
      const client = clients[count - 1];
      expect(active()).toEqual([client.sessions[0]]);
      const request = openViewRequestSchema.parse(
        client.subscribesAtVersion[0].params,
      );
      expect(request).toMatchObject({ epicId, resource: { kind: "task" } });
      generations.add(request.generation);
      expect(generations.size).toBe(count);
    };
    let leave: (() => void) | undefined;
    try {
      for (const [index, { tabId, epicId }] of tabs.entries()) {
        leave?.();
        expect(active()).toHaveLength(0);
        leave = controller.attachSurface(epicId, tabId);
        checkSelected(epicId, index + 1);
      }
      const selected = tabs[20];
      controller.retry(selected.epicId);
      checkSelected(selected.epicId, 22);
      window.dispatchEvent(new Event("pagehide"));
      expect(active()).toHaveLength(0);
      expect(
        controller.readTabSnapshot(selected.epicId, selected.tabId).opening,
      ).toBeNull();
      window.dispatchEvent(new Event("pageshow"));
      checkSelected(selected.epicId, 23);
    } finally {
      leave?.();
    }
    expect(active()).toHaveLength(0);
    expect(clients.every((client) => client.isClosed())).toBe(true);
  });

  it("lets an owed write acquire a hidden worker without admitting any visible consumer", () => {
    const clients = observeTaskAdmissions();
    const controller = getEpicSessionController();
    openTestEpicTab(TAB_ID, EPIC_ID, "Named task");
    const release = controller.holdOwedWrite(EPIC_ID);
    try {
      expect(controller.readEntryStatusForTests(EPIC_ID)).toMatchObject({
        hasSession: true,
        demandHeld: true,
      });
      expect(controller.readTabSnapshot(EPIC_ID, TAB_ID)).toMatchObject({
        handle: null,
        opening: null,
      });
      expect(clients).toHaveLength(1);
      expect(clients[0].subscribes.map(({ method }) => method)).not.toContain(
        "epic.openView",
      );
    } finally {
      release();
    }
    expect(controller.readEntryStatusForTests(EPIC_ID)?.demandHeld).toBe(false);
  });
});

function openHiddenWorker() {
  const clients = observeTaskAdmissions();
  const controller = getEpicSessionController();
  openTestEpicTab(TAB_ID, EPIC_ID, "Named task");
  const release = controller.holdOwedWrite(EPIC_ID);
  return [clients[0], controller, release] as const;
}

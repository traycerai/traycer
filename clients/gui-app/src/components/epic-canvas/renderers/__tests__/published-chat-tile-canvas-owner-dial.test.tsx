import {
  fixtureState,
  installPublishedChatTileHooks,
  mountPublishedChatCanvas,
  OFFLINE_OWNER_ROW,
} from "./published-chat-tile-test-support";

import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { chatSubscribeV17 } from "@traycer/protocol/host/agent/gui/contracts";
import { RemoteDialDemand } from "@traycer-clients/shared/host-transport/remote/remote-dial-demand";
import { createRecordingStreamClient } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import { create } from "zustand";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import { useAuthStore } from "@/stores/auth/auth-store";
import * as directory from "@/hooks/host/use-host-directory-entry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import * as streams from "@/hooks/host/use-host-stream-client-for";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import {
  OtherOriginDial,
  otherOriginDialsInFlight,
} from "@/providers/other-origin-feed-admission";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";

installPublishedChatTileHooks(undefined);

describe("published chat while its computer connects", () => {
  const canvas = mountPublishedChatCanvas();
  const { OWNER_NODE } = canvas;

  function changeAccount() {
    const profile = {
      userId: "u-2",
      userName: "Another reader",
      email: "u2@example.test",
    };
    const identity = {
      userId: profile.userId,
      username: profile.userName,
      providerHandle: null,
    };
    fixtureState.accountBinding?.hostClient.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-2",
        identity,
      }),
    );
    useAuthStore.setState({ profile, contextMetadata: identity });
  }

  type Scenario =
    | "personal"
    | "offline"
    | "team"
    | "ownerless"
    | "collaborator"
    | "other user";
  function computerOwner(
    scenario: Scenario,
  ): RemoteHostDirectoryEntry["owner"] {
    if (scenario === "ownerless") return null;
    if (scenario === "team") return { kind: "team", id: "other", name: "Team" };
    const belongsToSecondUser =
      scenario === "other user" || scenario === "collaborator";
    return { kind: "user", id: belongsToSecondUser ? "u-2" : "u-1" };
  }

  async function openCopy(withdrawFirst: boolean, scenario: Scenario) {
    const source = fixtureState.accountBinding?.directory.findById(
      OWNER_NODE.hostId,
    );
    if (!source || !isRemoteHostDirectoryEntry(source))
      throw new Error("expected owner row");
    const useRow = create<RemoteHostDirectoryEntry>(() => ({
      ...(scenario === "offline" ? OFFLINE_OWNER_ROW : source),
      hostId: OWNER_NODE.hostId,
      owner: computerOwner(scenario),
    }));
    const read = directory.useHostDirectoryEntry;
    const override = vi
      .spyOn(directory, "useHostDirectoryEntry")
      .mockImplementation(function useEntry(id) {
        const entry = read(id);
        const row = useRow();
        return id === OWNER_NODE.hostId ? row : entry;
      });
    onTestFinished(() => {
      override.mockRestore();
    });
    await canvas.renegotiateCurrentPoolSession(chatSubscribeV17.schemaVersion);
    canvas.installRealPoolTransportForFirstStream();
    const authority = mountTestSelectionAuthority({
      hosts: [
        fleetHost(OWNER_NODE.hostId, "remote"),
        fleetHost("host-1", "remote"),
      ],
    });
    expect(authority.snapshot().returnWatchHostIds).toContain(
      OWNER_NODE.hostId,
    );
    authority.connectComputer("host-1");
    const serving = authority.finishReturnDamping();
    expect(serving.servingPeer).toEqual({ kind: "computer", hostId: "host-1" });
    expect(serving.returnWatchHostIds ?? []).toEqual([]);
    handleHostIds.set(canvas.session, "host-1");

    // The first computer serves the task and the return watch releases the
    // other one mid-dial. The cloud feed no longer wants its permit.
    const demand = new RemoteDialDemand();
    const releaseWatch = demand.retain(undefined);
    let wanted = true;
    const feed = new OtherOriginDial(OWNER_NODE.hostId, () => wanted);
    const unmount = feed.mount();
    feed.start(false);
    const clientDemand = new RemoteDialDemand();
    const releaseFeed = clientDemand.retain(feed);
    const releaseClient = demand.retain(clientDemand);
    onTestFinished(() => {
      releaseClient();
      releaseFeed();
    });
    function withdraw() {
      releaseWatch();
      wanted = false;
      unmount();
      demand.request();
    }
    if (withdrawFirst) {
      withdraw();
      expect(demand.read()).toBe("waiting");
    } else demand.release();
    expect(otherOriginDialsInFlight()).toBe(0);

    let forceClose: () => void = () => {
      throw new Error("no client");
    };
    const dial = vi
      .spyOn(streams, "buildHostStreamClient")
      .mockImplementation((params) => {
        expect(params.target.hostId).toBe(OWNER_NODE.hostId);
        expect(params.autoStart).toBe(true);
        const close = demand.retain(params.dialDemand);
        const listeners = new Set<() => void>();
        let closed = false;
        forceClose = () => {
          closed = true;
          close();
          for (const listener of listeners) listener();
        };
        return {
          ...createRecordingStreamClient().client,
          instanceId: "copy-owner",
          close,
          isClosed: () => closed,
          isReady: () => false,
          notifyBearerRotated: () => undefined,
          notifyCloudVerdictChanged: () => undefined,
          reconnectAll: () => undefined,
          getMethodSupport: () => "unknown",
          subscribeMethodSupport: () => () => undefined,
          subscribeAvailabilityRecovered: () => () => undefined,
          getClosedReason: () => null,
          onClosed: (listener) => {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
        };
      });
    onTestFinished(() => {
      dial.mockRestore();
    });
    if (scenario === "collaborator") {
      changeAccount();
      const chat = canvas.session.store.getState().chats.byId[OWNER_NODE.id];
      canvas.setChatProjectionsForTest([{ ...chat, ownedByViewer: false }]);
    }
    const paneId = canvas.openCanvasChat(OWNER_NODE);
    const view = canvas.renderCanvas();
    expect(await screen.findByText("here is the change")).not.toBeNull();
    if (!withdrawFirst) withdraw();
    return {
      view,
      dial,
      demand,
      authority,
      paneId,
      useRow,
      forceClose: () => forceClose(),
    };
  }

  it.each([true, false])(
    "holds the owner until the chat can subscribe (withdraw first: %s)",
    async (withdrawFirst) => {
      const { dial, demand, authority } = await openCopy(
        withdrawFirst,
        "personal",
      );
      expect(demand.read()).toBe("interactive");
      expect(dial).toHaveBeenCalledTimes(1);
      expect(canvas.canvasHandle(OWNER_NODE, "owner")).toBeNull();
      act(() => {
        authority.connectComputer(OWNER_NODE.hostId);
      });
      await canvas.waitForCanvasHandle(OWNER_NODE, "owner");
      expect(canvas.canvasStreamCallbacks).toHaveLength(1);
      expect(demand.read()).toBe("interactive");
      canvas.deliverWindow(
        canvas.canvasStreamCallbacks[0],
        "Live owner transcript",
      );
      await waitFor(() =>
        expect(document.body.textContent).toContain("Live owner transcript"),
      );
      expect(demand.read()).toBe("waiting");
    },
  );

  it("returns the interest to the waiting feed when the copy closes mid-dial", async () => {
    const { view, demand, dial } = await openCopy(true, "personal");
    expect(demand.read()).toBe("interactive");
    view.unmount();
    demand.request();
    expect(demand.read()).toBe("waiting");
    expect(otherOriginDialsInFlight()).toBe(0);
    expect(dial).toHaveBeenCalledTimes(1);
  });

  it("releases the concealed copy when another computer's copy is selected", async () => {
    const { demand, paneId, dial } = await openCopy(true, "personal");
    const other = makePublishedChatTileRef({
      taskId: canvas.TASK_ID,
      chatId: "other-chat",
      ownerUserId: "u-2",
      ownerHostId: "other-computer",
      name: "Shared chat",
      hostId: "host-1",
    });
    const store = useEpicCanvasStore.getState();
    act(() => {
      store.openTileInTab(canvas.TAB_ID, other);
    });
    expect(demand.read()).toBe("waiting");
    expect(dial).toHaveBeenCalledTimes(1);
    act(() =>
      store.setActiveTileTab(canvas.TAB_ID, paneId, OWNER_NODE.instanceId),
    );
    expect(demand.read()).toBe("interactive");
  });

  it.each([
    "offline",
    "team",
    "ownerless",
    "collaborator",
    "other user",
  ] as const)("does not dial the %s case", async (scenario) => {
    const { dial, demand } = await openCopy(true, scenario);
    expect(dial).not.toHaveBeenCalled();
    expect(demand.read()).toBe("waiting");
  });

  it.each([true, false])(
    "follows document visibility (initially hidden: %s)",
    async (hidden) => {
      onTestFinished(() => __setBrowserDocumentHiddenForTests(false));
      __setBrowserDocumentHiddenForTests(hidden);
      const { dial, demand } = await openCopy(true, "personal");
      expect(dial).toHaveBeenCalledTimes(hidden ? 0 : 1);
      act(() => __setBrowserDocumentHiddenForTests(true));
      expect(demand.read()).toBe("waiting");
      act(() => __setBrowserDocumentHiddenForTests(false));
      expect(demand.read()).toBe("interactive");
      expect(dial).toHaveBeenCalledTimes(hidden ? 1 : 2);
    },
  );

  it("keeps the dial across metadata changes and rebuilds a closed client with the latest row", async () => {
    const { dial, forceClose, demand, useRow } = await openCopy(
      true,
      "personal",
    );
    act(() => useRow.setState({ label: "Renamed computer" }));
    expect(dial).toHaveBeenCalledTimes(1);
    act(forceClose);
    await waitFor(() => expect(dial).toHaveBeenCalledTimes(2));
    expect(dial.mock.calls[1][0].target.label).toBe("Renamed computer");
    expect(demand.read()).toBe("interactive");
  });

  it("resumes for the same account only when cloud access returns", async () => {
    const { dial, demand, forceClose } = await openCopy(true, "personal");
    act(() => {
      useAuthStore.setState({ status: "unverified" });
      forceClose();
    });
    expect(demand.read()).toBe("waiting");
    expect(dial).toHaveBeenCalledTimes(1);
    act(() => useAuthStore.setState({ status: "signed-in" }));
    expect(demand.read()).toBe("interactive");
    expect(dial).toHaveBeenCalledTimes(2);
  });

  it.each(["owner", "account"])(
    "releases on a change of %s",
    async (change) => {
      const { dial, demand, useRow } = await openCopy(true, "personal");
      act(() => {
        if (change === "owner")
          useRow.setState({ owner: { kind: "user", id: "u-2" } });
        else changeAccount();
      });
      expect(demand.read()).toBe("waiting");
      expect(dial).toHaveBeenCalledTimes(1);
    },
  );
});

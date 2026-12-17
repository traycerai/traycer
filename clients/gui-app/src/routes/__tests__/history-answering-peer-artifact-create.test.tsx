import {
  mountServingPeer,
  makeWrapper,
  makeBinding,
  artifactTreeSnapshotMeta,
  artifactTreeEntry,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import { describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import * as Y from "yjs";
import { DndContext } from "@dnd-kit/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { hostRpcRegistry } from "@traycer/protocol/host";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { type CreateArtifactRequest } from "@traycer/protocol/host/epic/unary-schemas";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { useEpicCreateArtifact } from "@/hooks/epic/use-epic-node-mutations";
import { DEFAULT_EPIC_NODE_NAMES } from "@/lib/artifacts/node-display";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { TooltipProvider } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host-error-toast";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { ArtifactTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { type EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import { type EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

describe("History routes its loader, hook, and retained pages through one answering peer", () => {
  it.each([
    ["spec", "E_WRITE_NOT_STARTED"],
    ["canvas", "E_WRITE_NOT_STARTED"],
  ] as const)(
    "keeps pool %s artifact create on its exact %s answer path",
    async (artifactType, code) => {
      const requestId = `pool-artifact-create-${code}`;
      const messenger = new MockHostMessenger({
        registry: hostRpcRegistry,
        requestId: () => requestId,
        handlers: {
          "epic.createArtifact": () => {
            const error = HostRpcError.fromWireEnvelope(
              {
                code,
                message:
                  "The pool refused artifact creation before starting it.",
              },
              requestId,
              "epic.createArtifact",
            );
            markTargetAnswer(error);
            throw error;
          },
        },
      });
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      const binding = await makeBinding(
        queryClient,
        messenger,
        null,
        undefined,
      );
      recordNegotiatedHostManifest(POOL_HOST_ID, {
        "epic.createArtifact": { major: 1, minor: 1 },
      });
      await mountServingPeer({ kind: "pool" }, [], null);
      const noticesBefore = toast.getToasts().length;
      const error = vi.spyOn(toast, "error");
      const track = vi.spyOn(Analytics.getInstance(), "track");
      const hostWrapper = makeWrapper(queryClient, binding);
      const wrapper = ({ children }: { readonly children: ReactNode }) =>
        createElement(
          EpicSessionHostClientContext.Provider,
          {
            value: binding.hostClient.createRequesterForHostId(POOL_HOST_ID),
          },
          createElement(hostWrapper, null, children),
        );
      const { result } = renderHook(() => useEpicCreateArtifact(), {
        wrapper,
      });
      const variables = {
        epicId: "pool-create-epic",
        parentId: null,
        artifactType,
        title: "Pool-created artifact",
      } satisfies CreateArtifactRequest;

      await act(async () => {
        await expect(
          result.current.mutateAsync(variables),
        ).rejects.toMatchObject({ code });
      });

      expect(
        messenger.calls.map((call) => ({
          hostId: call.authority.endpoint.hostId,
          method: call.method,
          params: call.params,
        })),
      ).toEqual([
        {
          hostId: POOL_HOST_ID,
          method: "epic.createArtifact",
          params: variables,
        },
      ]);
      expect(
        toast
          .getToasts()
          .slice(noticesBefore)
          .filter(
            (notice) =>
              "title" in notice && notice.title === HOST_UNKNOWN_OUTCOME_NOTICE,
          ),
      ).toHaveLength(0);
      expect(error).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith("Couldn't create artifact.");
      expect(track).not.toHaveBeenCalledWith(
        AnalyticsEvent.ArtifactCreated,
        expect.objectContaining({ kind: artifactType }),
      );
    },
  );

  it.each(["spec", "canvas"] as const)(
    "projects a pool %s create from a later authoritative tree after exact unknown without opening or replaying it",
    async (artifactType) => {
      const epicId = `pool-create-projection-${artifactType}`;
      const parentId = "pool-parent-artifact";
      const authoritativeArtifactId = `authoritative-${artifactType}`;
      const requestId = `pool-create-unknown-${artifactType}`;
      const messenger = new MockHostMessenger({
        registry: hostRpcRegistry,
        requestId: () => requestId,
        handlers: {
          "epic.createArtifact": () => {
            const error = HostRpcError.fromWireEnvelope(
              {
                code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
                message:
                  "The pool could not confirm whether the artifact was created.",
              },
              requestId,
              "epic.createArtifact",
            );
            markTargetAnswer(error);
            throw error;
          },
        },
      });
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      const binding = await makeBinding(
        queryClient,
        messenger,
        null,
        undefined,
      );
      recordNegotiatedHostManifest(POOL_HOST_ID, {
        "epic.createArtifact": { major: 1, minor: 1 },
      });
      await mountServingPeer({ kind: "pool" }, [], null);

      const authorityDoc = new Y.Doc();
      const epic = authorityDoc.getMap<unknown>("epic");
      const artifacts = new Y.Map<unknown>();
      artifacts.set(
        parentId,
        artifactTreeEntry(parentId, "ticket", "Parent artifact", null),
      );
      epic.set("artifacts", artifacts);
      epic.set("chats", new Y.Map<unknown>());

      const callbacksRef: { current: EpicStreamCallbacks | null } = {
        current: null,
      };
      const streamClientFactory: EpicStreamClientFactory = (
        _streamEpicId,
        callbacks,
      ) => {
        callbacksRef.current = callbacks;
        return {
          applyUpdate: () => undefined,
          awareness: () => undefined,
          applyArtifactRoomUpdate: () => undefined,
          artifactRoomAwareness: () => undefined,
          retryMigration: () => undefined,
          close: () => undefined,
        };
      };
      const handle = openStoreForTest({
        epicId,
        userId: null,
        factories: { streamClientFactory, laneSelection: null },
        writeCommand: null,
      });
      const callbacks = callbacksRef.current;
      if (callbacks === null) throw new Error("stream factory not invoked");
      callbacks.onConnectionStatus("open", null, false, null);
      callbacks.onSnapshot(
        artifactTreeSnapshotMeta(epicId),
        Y.encodeStateAsUpdate(authorityDoc),
      );
      await handle.flush();

      const noticesBefore = toast.getToasts().length;
      const track = vi.spyOn(Analytics.getInstance(), "track");
      const user = userEvent.setup();
      const hostClient =
        binding.hostClient.createRequesterForHostId(POOL_HOST_ID);
      render(
        <HostRuntimeContext.Provider value={binding}>
          <QueryClientProvider client={queryClient}>
            <EpicSessionHostClientContext.Provider value={hostClient}>
              <EpicSessionContext.Provider value={handle}>
                <TooltipProvider>
                  <DndContext>
                    <ArtifactTreePanelBody
                      epicId={epicId}
                      tabId="pool-create-tab"
                    />
                  </DndContext>
                </TooltipProvider>
              </EpicSessionContext.Provider>
            </EpicSessionHostClientContext.Provider>
          </QueryClientProvider>
        </HostRuntimeContext.Provider>,
      );
      const hasCreatedArtifactTile = (): boolean =>
        Object.values(useEpicCanvasStore.getState().canvasByTabId).some(
          (canvas) =>
            Object.values(canvas?.tilesByInstanceId ?? {}).some(
              (tile) => tile?.id === authoritativeArtifactId,
            ),
        );

      await user.click(screen.getByTestId(`epic-sidebar-add-${parentId}`));
      await user.click(
        await screen.findByTestId(
          `epic-sidebar-add-${artifactType}-${parentId}`,
        ),
      );
      await waitFor(() => {
        expect(
          messenger.calls.filter(
            (call) => call.method === "epic.createArtifact",
          ),
        ).toHaveLength(1);
        expect(
          toast
            .getToasts()
            .slice(noticesBefore)
            .some(
              (notice) =>
                "title" in notice &&
                notice.title === HOST_UNKNOWN_OUTCOME_NOTICE,
            ),
        ).toBe(true);
      });
      expect(
        messenger.calls
          .filter((call) => call.method === "epic.createArtifact")
          .map((call) => ({
            hostId: call.authority.endpoint.hostId,
            method: call.method,
            params: call.params,
          })),
      ).toEqual([
        {
          hostId: POOL_HOST_ID,
          method: "epic.createArtifact",
          params: {
            epicId,
            parentId,
            artifactType,
            title: DEFAULT_EPIC_NODE_NAMES[artifactType],
          },
        },
      ]);
      expect(
        screen.queryByTestId(`epic-sidebar-item-${authoritativeArtifactId}`),
      ).toBeNull();
      expect(hasCreatedArtifactTile()).toBe(false);

      const beforeAuthoritativeUpdate = Y.encodeStateVector(authorityDoc);
      authorityDoc.transact(() => {
        artifacts.set(
          authoritativeArtifactId,
          artifactTreeEntry(
            authoritativeArtifactId,
            artifactType,
            `Authoritative ${artifactType}`,
            parentId,
          ),
        );
      });
      await act(async () => {
        callbacks.onUpdate(
          Y.encodeStateAsUpdate(authorityDoc, beforeAuthoritativeUpdate),
        );
        await handle.flush();
      });

      expect(handle.store.getState().tree.childrenByParent[parentId]).toContain(
        authoritativeArtifactId,
      );
      const parentRow = screen.getByTestId(`epic-sidebar-item-${parentId}`);
      const parentTreeItem = parentRow.closest('[role="treeitem"]');
      if (parentTreeItem?.getAttribute("aria-expanded") !== "true") {
        const chevron = parentRow.querySelector("span[aria-hidden='true']");
        if (chevron === null) throw new Error("parent row has no tree chevron");
        fireEvent.click(chevron);
      }

      const projectedRow = await screen.findByTestId(
        `epic-sidebar-item-${authoritativeArtifactId}`,
      );
      expect(projectedRow.textContent).toContain(
        `Authoritative ${artifactType}`,
      );
      expect(
        messenger.calls.filter((call) => call.method === "epic.createArtifact"),
      ).toHaveLength(1);
      expect(hasCreatedArtifactTile()).toBe(false);
      expect(track).not.toHaveBeenCalledWith(
        AnalyticsEvent.ArtifactCreated,
        expect.objectContaining({ kind: artifactType }),
      );
      authorityDoc.destroy();
    },
  );
});

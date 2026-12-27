const bindingMock = vi.hoisted(
  (): { current: { readonly hostClient: unknown } | null } => ({
    current: null,
  }),
);

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => bindingMock.current,
}));

import { busyAgentIds } from "@/lib/comm-graph/office/__tests__/busy-agent-ids";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useAgentsNamedBy,
  useAgentsOfChatList,
} from "@/components/epic-canvas/comm-graph/__tests__/use-agents-of-chat-list";
import {
  commGraphMessageOf,
  heldFeedOf,
} from "@/lib/comm-graph/__tests__/held-feed-fixture";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import type {
  OfficeAgentInput,
  OfficeAgentStatus,
  OfficeAppearance,
} from "@/lib/comm-graph/office/office-types";
import { hostQueryKeys } from "@/lib/query-keys";
import { createAppQueryClient } from "@/lib/query-client";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import { THREAD_FAMILY_WIRE_RECORDS } from "../test-support/thread-family-records";
import {
  createLaneSessionDriver,
  laneTask,
} from "../test-support/lane-session-fixture";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-test";
const HOST = "host-1";
const CHAT_ID = "doc-chat";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "opus",
  permissionMode: "full_access",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

async function sessionWithDocumentRow(
  summary: string | null,
  extraRows: ReadonlyArray<CompatibleChatRecordSummary>,
  includeDocumentRow: boolean,
): Promise<OpenedStoreForTest> {
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: "viewer-1",
    factories: lanes.factories,
    writeCommand: null,
  });
  lanes.serve(laneTask({ title: "Epic test", permissionRole: "editor" }));
  handle.store.getState().applyChatRecords(
    [
      ...(includeDocumentRow
        ? [
            {
              ...chatListRow(CHAT_ID, "Doc chat", 0),
              ownerUserId: "viewer-1",
              originHostId: HOST,
              docResident: true,
              runSettingsSummary: summary,
            },
          ]
        : []),
      ...extraRows,
    ],
    null,
  );
  await handle.flush();
  return handle;
}

let session: OpenedStoreForTest | null = null;

const queryClient = createAppQueryClient();

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  queryClient.clear();
  bindingMock.current = null;
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  session?.dispose();
  session = null;
});

function bindHost(
  runSettings: () => ChatRunSettings | null,
): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) =>
      id === HOST ? { ...mockLocalHostEntry, hostId: HOST } : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {
        "epic.getChatRunSettingsBatch": (params) => {
          const settings = runSettings();
          return {
            entries: params.chatIds.map((chatId) => ({
              chatId,
              settings,
            })),
          };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok",
      identity: {
        userId: "viewer-1",
        username: "viewer-1",
        providerHandle: null,
      },
    }),
  );
  recordNegotiatedHostManifest(HOST, {
    "epic.getChatRunSettingsBatch": { major: 2, minor: 2 },
  });
  useAuthStore.setState({
    contextMetadata: { userId: "viewer-1", username: "viewer-1" },
  });
  bindingMock.current = {
    hostClient: {
      createRequesterForHostId: (hostId: string) =>
        spine.createRequesterForHostId(hostId),
    },
  };
  return spine;
}

function sessionWrapper(handle: OpenedStoreForTest) {
  return (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={handle}>{props.children}</EpicSessionContext>
    </QueryClientProvider>
  );
}

function renderAgents(handle: OpenedStoreForTest, readsModels: boolean) {
  return renderHook(() => useAgentsOfChatList(readsModels), {
    wrapper: sessionWrapper(handle),
  });
}

async function sessionWithThreadFamily(): Promise<OpenedStoreForTest> {
  return sessionWithDocumentRow("claude", THREAD_FAMILY_WIRE_RECORDS, false);
}

describe("thread family in the comm graph and Office", () => {
  it("puts a thread node under its bot even when its stored origin is another thread", async () => {
    session = await sessionWithThreadFamily();

    const { result } = renderAgents(session, false);
    expect(result.current.nodes.find((node) => node.id === "Y")).toMatchObject({
      parentId: "B",
    });
  });

  it("keeps Y out of X's Office team after building from the same projected nodes", async () => {
    session = await sessionWithThreadFamily();
    // A worker is an agent here while a message names it.
    const workersNamed = heldFeedOf({
      events: ["worker-X", "worker-Y"].map((receiverAgentId, index) =>
        commGraphMessageOf({
          id: index + 1,
          senderAgentId: "B",
          receiverAgentId,
        }),
      ),
    });
    const { result } = renderHook(() => useAgentsNamedBy(workersNamed, false), {
      wrapper: sessionWrapper(session),
    });
    const appearance: OfficeAppearance = {
      skin: "#e0b08a",
      hair: "#3a2a1a",
      hairStyle: 0,
      shirt: "#3b6fd6",
      pants: "#22262b",
      accent: "#7fd6ff",
    };
    const agents: ReadonlyArray<OfficeAgentInput> = result.current.nodes.map(
      (node) => ({
        id: node.id,
        name: node.name,
        kind: node.kind,
        hostId: node.hostId,
        archivedAt: node.archivedAt,
        modelTier: "medium",
        harnessId: node.harnessId,
        model: node.model,
        parentId: node.parentId,
        archived: node.archived,
        createdAt: node.createdAt,
        appearance,
      }),
    );
    const office = shownOfficePopulation({
      agents,
      namedAgentIds: busyAgentIds(new Map<string, OfficeAgentStatus>()),
    });

    expect(office.hosts[0]?.hqAgentId).toBe("B");
    expect(office.teamOf("X")?.memberAgentIds).toEqual(["X", "worker-X"]);
    expect(office.teamOf("Y")?.leadAgentId).toBe("Y");
    expect(office.teamOf("Y")?.memberAgentIds).toEqual(["Y", "worker-Y"]);
  });
});

describe("Office models for a document-resident chat listed by its host", () => {
  it.each([
    { summary: "codex", harnessId: "codex", model: null },
    { summary: "future-harness", harnessId: null, model: null },
    { summary: "claude", harnessId: "claude", model: "opus" },
    { summary: null, harnessId: null, model: "opus" },
  ])(
    "uses the host's model only when compatible with the listed harness $summary",
    async ({ summary, harnessId, model }) => {
      bindHost(() => SETTINGS);
      session = await sessionWithDocumentRow(summary, [], true);
      vi.useFakeTimers();

      const { result } = renderAgents(session, true);
      expect(
        result.current.nodes.find((entry) => entry.id === CHAT_ID),
      ).toMatchObject({
        harnessId,
        model: null,
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });

      expect(
        result.current.nodes.find((entry) => entry.id === CHAT_ID),
      ).toMatchObject({
        harnessId,
        model,
      });
    },
  );

  it.each(["invalidation", "credentials"] as const)(
    "keeps an authoritative null when a refresh fails after %s",
    async (refresh) => {
      let answer: ChatRunSettings | null = SETTINGS;
      let fail = false;
      const host = bindHost(() => {
        if (fail) throw new Error("host unavailable");
        return answer;
      });
      session = await sessionWithDocumentRow("claude", [], true);
      vi.useFakeTimers();
      const { result } = renderAgents(session, true);
      const model = () =>
        result.current.nodes.find((entry) => entry.id === CHAT_ID)?.model;
      const queryKey = hostQueryKeys.methodScope(
        HOST,
        "epic.getChatRunSettingsBatch",
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(model()).toBe("opus");

      answer = null;
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey });
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(model()).toBeNull();
      expect(
        result.current.nodes.find((entry) => entry.id === CHAT_ID)?.harnessId,
      ).toBe("claude");
      fail = true;
      await act(async () => {
        if (refresh === "credentials") {
          for (const userId of ["other-1", "viewer-1"]) {
            host.setRequestContext(
              createRequestContextFixture({
                origin: "renderer",
                bearerToken: `tok-${userId}`,
                identity: { userId, username: userId, providerHandle: null },
              }),
            );
          }
        } else {
          await queryClient.invalidateQueries({ queryKey });
        }
        await vi.advanceTimersByTimeAsync(1);
      });
      const [query] = queryClient.getQueryCache().findAll({ queryKey });
      expect([query.state.status, query.state.fetchStatus]).toEqual([
        "error",
        "idle",
      ]);
      expect(model()).toBeNull();
    },
  );
});

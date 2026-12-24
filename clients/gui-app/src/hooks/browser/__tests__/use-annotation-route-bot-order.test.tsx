import { useMemo, type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  SESSION_HOST_ID,
  warmSendToTask,
} from "@/components/task-bots/__tests__/send-to-task";
import { OrganizationBotOrderFixture } from "@/__tests__/organization-bot-order-fixtures";
import { useBrowserAnnotationSession } from "@/hooks/browser/use-browser-annotation-session";
import {
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { createAnnotationBridge } from "@/hooks/browser/__tests__/annotation-bridge-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLastFocusedChatStore } from "@/stores/chat/last-focused-chat-store";

const EPIC_ID = "task-annotation-bot-order";
const HOST = SESSION_HOST_ID;
const DRAFT_ID = "chat-draft:route-draft";

function openTask(): void {
  warmSendToTask(EPIC_ID, [
    chatProjection("bot-beta", {
      title: "Beta",
      userId: "viewer",
      hostId: HOST,
      chatKind: "bot",
      createdAt: 2,
    }),
    chatProjection("bot-alpha", {
      title: "Alpha",
      userId: "viewer",
      hostId: HOST,
      chatKind: "bot",
      createdAt: 1,
    }),
    chatProjection("thread-alpha", {
      title: "Alpha thread",
      userId: "viewer",
      hostId: HOST,
      chatKind: "thread",
      parentId: "bot-alpha",
      threadOf: "bot-alpha",
      createdAt: 3,
    }),
  ]);
}

function draft(): ChatDraft {
  return {
    botHostId: undefined,
    windowId: "window-1",
    id: DRAFT_ID,
    chatId: "draft-chat",
    messageId: "draft-message",
    clientActionId: "draft-action",
    revision: 0,
    attempt: 0,
    token: null,
    userId: "viewer",
    epicId: EPIC_ID,
    hostId: HOST,
    thread: null,
    fork: null,
    anchorTitle: null,
    anchorText: null,
    startMessage: null,
    content: { type: "doc", content: [{ type: "paragraph" }] },
    selection: null,
    browserAnnotations: [],
    crops: [],
    files: [],
    settings: null,
    workspace: null,
    overrides: {},
    overrideMask: {
      harnessId: false,
      model: false,
      permissionMode: false,
      reasoningEffort: false,
      serviceTier: false,
      agentMode: false,
      profileId: false,
      ultracode: false,
    },
    submission: null,
    destination: null,
    transfer: null,
    issue: null,
  };
}

function InOpenTask(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("task not open");
  return (
    <EpicSessionContext value={handle}>{props.children}</EpicSessionContext>
  );
}

function WithServedOrder(props: { readonly children: ReactNode }): ReactNode {
  return (
    <OrganizationBotOrderFixture
      botOrders={[
        {
          taskId: EPIC_ID,
          version: "0",
          entries: ["me:bot-beta", "me:bot-alpha"],
        },
      ]}
    >
      <InOpenTask>{props.children}</InOpenTask>
    </OrganizationBotOrderFixture>
  );
}

function tileKey(tileInstanceId: string) {
  return {
    viewTabId: "view-1",
    paneId: "pane-1",
    tileInstanceId,
    pageSessionId: "page-1",
  };
}

async function routeWith(
  wrapper: ({ children }: { readonly children: ReactNode }) => ReactNode,
) {
  const bridge = createAnnotationBridge();
  const rendered = renderHook(
    () => {
      const key = useMemo(() => tileKey("browser-tile"), []);
      return useBrowserAnnotationSession({
        browserView: bridge.browserView,
        tileKey: key,
        status: "ready",
        epicId: EPIC_ID,
        browserHostId: HOST,
        driverChatId: null,
      });
    },
    { wrapper },
  );
  act(() => rendered.result.current.toggle());
  await waitFor(() => expect(bridge.setTargets).toHaveBeenCalled());
  const route = bridge.setTargets.mock.lastCall?.[0];
  if (route === undefined) throw new Error("route was not pushed");
  rendered.unmount();
  return route;
}

beforeEach(() => {
  openTask();
  useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  useAuthStore.setState({
    profile: {
      userId: "viewer",
      userName: "Viewer",
      email: "viewer@example.com",
    },
  });
  useLastFocusedChatStore.setState({ chatIdByEpicId: {} });
  useChatDrafts.setState(new Map([[DRAFT_ID, draft()]]), true);
  const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(EPIC_ID);
  if (tabId === null) throw new Error("task tab was not created");
  useEpicCanvasStore.getState().openTileInTab(tabId, {
    type: "chat-draft",
    id: DRAFT_ID,
    instanceId: "draft-instance",
    hostId: HOST,
    name: "Draft",
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useChatDrafts.setState(new Map(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLastFocusedChatStore.setState({ chatIdByEpicId: {} });
  useAuthStore.setState({ profile: null });
});

describe("browser annotation bot order", () => {
  it("orders recipients before drafts while keeping the base-list default", async () => {
    const baseline = await routeWith(InOpenTask);
    const ordered = await routeWith(WithServedOrder);
    expect(baseline.defaultChatId).toBe("bot-alpha");
    expect(ordered.defaultChatId).toBe(baseline.defaultChatId);
    expect(ordered.targets.map((target) => target.chatId)).toEqual([
      "bot-beta",
      "bot-alpha",
      "thread-alpha",
      DRAFT_ID,
    ]);
  });
});

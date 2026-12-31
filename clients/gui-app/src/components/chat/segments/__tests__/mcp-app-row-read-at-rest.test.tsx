// An MCP App row in a chat Traycer cloud serves (its computer is offline, or it
// is at rest): the app's session is on that computer, so the REAL row answers
// each of the app's calls at once with the bridge's `session-unavailable`
// refusal and sends the computer no frame, and says where the session is over
// the app's last result. One real client dispatches to a recording transport
// per peer: the cloud answers the row's artifact object read, and the computer
// is the peer a `chat.mcpApp.*` call would reach.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ToolCallMcpAppStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  ChatAttachmentScopeContext,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import {
  COMPUTER_ENTRY,
  createReadAtRestPeers,
  type ReadAtRestPeers,
} from "@/components/epic-canvas/__tests__/chat-tile-read-at-rest-peers";
import { readAtRestState } from "@/components/epic-canvas/__tests__/chat-tile-read-at-rest-state";
import { SAVED_CREATOR_USER_ID } from "@/components/epic-canvas/__tests__/chat-tile-evicted-send-mock-state";
import { McpAppRow } from "@/components/chat/segments/mcp-app-row";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { HostRpcRegistry } from "@/lib/host";
import type { SandboxAppRequestHandler } from "@/lib/sandbox/bridge-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  ResolvedThemeContext,
  type ResolvedThemeContextValue,
} from "@/providers/use-resolved-theme";

interface FrameProps {
  readonly appRequests: SandboxAppRequestHandler | null;
}

const mocks = vi.hoisted(() => ({
  frame: { props: null as FrameProps | null },
  requester: { current: null as HostRequester<HostRpcRegistry> | null },
}));

// The runtime binding the row resolves a computer's client through: one object
// per spine, since a binding that changes identity every read re-renders its
// consumers forever.
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  const state =
    await import("@/components/epic-canvas/__tests__/chat-tile-read-at-rest-state");
  const { stableTestHostRequester } =
    await import("@/lib/host/test-support/stable-host-requester");
  const bindings = new WeakMap<object, object>();
  const binding = () => {
    const spine = state.requireSpine();
    let bound = bindings.get(spine);
    if (bound === undefined) {
      bound = {
        hostClient: spine,
        directory: {
          awaitsFirstListing: () => false,
          list: () => Promise.resolve([]),
          onChange: () => ({ dispose: () => undefined }),
          findById: (hostId: string) => spine.resolveHostById(hostId),
        },
      };
      bindings.set(spine, bound);
    }
    return bound;
  };
  return {
    ...actual,
    getHostBindingSnapshot: binding,
    useHostBinding: binding,
    useOptionalHostClient: () =>
      stableTestHostRequester(state.requireSpine(), null),
    useHostClient: () => stableTestHostRequester(state.requireSpine(), null),
  };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => mocks.requester.current,
}));
// jsdom has no iframe document to run an app in; the stand-in keeps the
// request handler the sandbox bridge would call for the app.
vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: FrameProps) => {
    mocks.frame.props = props;
    return <div data-testid="sandbox-frame" />;
  },
}));

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const COMPUTER_ID = COMPUTER_ENTRY.hostId;
const VIEWER_ID = SAVED_CREATOR_USER_ID;
const SERVER = "Sheets";

// The chat's computer is the tab's bound host; the cloud serves the chat. The
// chat tile reads the computer's reachability once and carries it in the scope.
function cloudServedScope(
  computerOutOfReach: boolean,
): ChatAttachmentScopeValue {
  return {
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    hostId: COMPUTER_ID,
    servingHostId: POOL_HOST_ID,
    computerOutOfReach,
    imageWaitsFor: null,
    hostVersion: null,
    client: null,
  };
}

const STAMP: ToolCallMcpAppStamp = {
  server: SERVER,
  tool: "open_budget",
  resourceUri: "ui://sheets/budget",
  snapshot: { path: "files/mcp-apps/budget.html", sha256: "a".repeat(64) },
  csp: {
    connectDomains: [],
    resourceDomains: [],
    frameDomains: [],
    baseUriDomains: [],
  },
  permissions: [],
  prefersBorder: false,
  toolInput: { year: 2026 },
  toolResult: { content: [{ type: "text", text: "ok" }] },
  source: {
    originChatId: CHAT_ID,
    harnessId: "claude",
    nativeSessionId: "session-1",
    serverKey: "b".repeat(64),
  },
  modelContext: null,
};

const THEME: ResolvedThemeContextValue = {
  resolvedTheme: "light",
  themePreset: "traycer-green",
};

function renderRow(input: {
  readonly scope: ChatAttachmentScopeValue;
  readonly tabHostId: string;
}): ReadAtRestPeers {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
  const peers = createReadAtRestPeers(queryClient, VIEWER_ID);
  peers.setPoolHandlers({
    "epic.readArtifactObject": () => ({
      kind: "text",
      text: "<main>budget</main>",
      mediaType: "text/html",
      networkPolicy: "https-only",
    }),
  });
  mocks.requester.current = peers.spine.createRequesterForHostId(POOL_HOST_ID);
  render(
    <QueryClientProvider client={queryClient}>
      <ResolvedThemeContext.Provider value={THEME}>
        <ChatAttachmentScopeContext.Provider value={input.scope}>
          <TabHostContext.Provider value={input.tabHostId}>
            <McpAppRow
              id="block-1"
              app={STAMP}
              fallback={<div data-testid="ordinary-tool-row" />}
            />
          </TabHostContext.Provider>
        </ChatAttachmentScopeContext.Provider>
      </ResolvedThemeContext.Provider>
    </QueryClientProvider>,
  );
  return peers;
}

function mcpAppMethodsSentTo(
  peers: ReadAtRestPeers,
  peer: "computer" | "pool",
): string[] {
  return peers
    .methodsSentTo(peer)
    .filter((method) => method.startsWith("chat.mcpApp."));
}

/** What the app inside the frame does: one JSON-RPC request to the host. */
function askAsApp(method: string, params: unknown): Promise<unknown> {
  const handler = mocks.frame.props?.appRequests ?? null;
  if (handler === null) throw new Error("the row gave the frame no handler");
  return handler(method, params);
}

beforeEach(() => {
  mocks.frame.props = null;
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: VIEWER_ID, userName: VIEWER_ID, email: "viewer@example.com" },
      { userId: VIEWER_ID, username: VIEWER_ID },
      [],
    );
});

afterEach(() => {
  cleanup();
  mocks.requester.current = null;
  readAtRestState.peers = null;
  useAuthStore.getState().setSignedOut();
});

describe("<McpAppRow /> in a chat whose computer is unreachable", () => {
  it("answers each app call at once without a frame, and says the session is on the computer", async () => {
    const peers = renderRow({
      scope: cloudServedScope(true),
      tabHostId: COMPUTER_ID,
    });
    await screen.findByTestId("sandbox-frame");

    await act(async () => {
      await askAsApp("tools/call", { name: "t", arguments: {} }).catch(
        () => undefined,
      );
    });
    await act(async () => {
      await askAsApp("resources/read", { uri: "ui://sheets/budget" }).catch(
        () => undefined,
      );
    });

    const notice = screen.getByTestId("mcp-app-unreachable");
    expect(notice.textContent).toContain("This app's session is on");
    expect(notice.textContent).toContain(
      "which is currently unreachable. The app still shows its last result.",
    );
    // The app is still on screen, showing its last result.
    expect(screen.getByTestId("sandbox-frame")).toBeTruthy();
    expect(mcpAppMethodsSentTo(peers, "computer")).toEqual([]);
    expect(mcpAppMethodsSentTo(peers, "pool")).toEqual([]);
  });
});

describe("<McpAppRow /> with a reachable computer", () => {
  it("sends a signed-in viewer's app call to the computer while the cloud serves", async () => {
    const peers = renderRow({
      scope: cloudServedScope(false),
      tabHostId: COMPUTER_ID,
    });
    peers.setComputerHandlers({
      "chat.mcpApp.callTool": () => ({
        kind: "result",
        result: { content: [{ type: "text", text: "row result 42" }] },
      }),
    });
    await screen.findByTestId("sandbox-frame");

    await act(async () => {
      expect(
        await askAsApp("tools/call", { name: "t", arguments: {} }),
      ).toEqual({
        content: [{ type: "text", text: "row result 42" }],
      });
    });

    expect(mcpAppMethodsSentTo(peers, "computer")).toEqual([
      "chat.mcpApp.callTool",
    ]);
    expect(mcpAppMethodsSentTo(peers, "pool")).toEqual([]);
    expect(
      peers.computer.calls
        .filter((call) => call.method === "chat.mcpApp.callTool")
        .map((call) => call.authority.endpoint.hostId),
    ).toEqual([COMPUTER_ID]);
  });
});

describe("<McpAppRow /> in a chat tile bound to Traycer cloud", () => {
  it("sends nothing and shows the offline notice, never that the host cannot run tools", async () => {
    const peers = renderRow({
      // A tile bound to Traycer cloud carries its computer as out of reach.
      scope: {
        ...cloudServedScope(true),
        hostId: POOL_HOST_ID,
        servingHostId: POOL_HOST_ID,
      },
      tabHostId: POOL_HOST_ID,
    });
    await screen.findByTestId("sandbox-frame");

    await act(async () => {
      await askAsApp("tools/call", { name: "t", arguments: {} }).catch(
        () => undefined,
      );
    });

    const notice = screen.getByTestId("mcp-app-unreachable");
    expect(notice.textContent).not.toContain("can't run tools here");
    // The cloud names no computer of the chat's.
    expect(notice.textContent).not.toContain("This app's session is on");
    expect(mcpAppMethodsSentTo(peers, "computer")).toEqual([]);
    expect(mcpAppMethodsSentTo(peers, "pool")).toEqual([]);
  });
});

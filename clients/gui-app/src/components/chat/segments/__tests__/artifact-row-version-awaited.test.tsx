import { act, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { ArtifactRow } from "@/components/chat/segments/artifact-row";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  ARTIFACT_ID,
  HOST_ID,
  NO_VERSIONS,
  versionTileHarness,
} from "@/components/epic-canvas/renderers/__tests__/artifact-version-tile-harness";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createAppQueryClient } from "@/lib/query-client";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { ChatFindForceTileInstanceIdContext } from "@/stores/chats/chat-find-force-store-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { savedVersion, scopeWithClient, STAMP } from "./artifact-row-fixtures";

const mocks = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

/** The chat's computer while it is suspended: nothing answers there. */
const SUSPENDED_HOST_ID = "host-suspended";

// The host client is the boundary, as in the version-tile suites: the card's
// version list is read by the app's own hooks and queries.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === HOST_ID ? mocks.client : null,
}));

vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: () => <div data-testid="sandbox-frame" />,
}));

const harness = versionTileHarness(mocks);

beforeEach(() => {
  harness.prepare();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  harness.reset();
});

/** What the turn showed, and what the page holds since. */
const CAPTURED = savedVersion(3, "c".repeat(64), 10, 3);
const LIVE = savedVersion(4, "d".repeat(64), 10, 4);

/** The chat is bound to `tabHostId`, and `HOST_ID` serves its pages. */
function renderCard(tabHostId: string): void {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Task");
  render(
    <EpicSessionContext.Provider value={harness.handle()}>
      <QueryClientProvider client={createAppQueryClient()}>
        <TooltipProvider>
          <ChatFindForceTileInstanceIdContext value="chat-tile">
            <EpicViewTabContext.Provider value={tabId}>
              <TabHostContext.Provider value={tabHostId}>
                <ChatAttachmentScopeContext.Provider
                  value={{
                    ...scopeWithClient(mocks.client),
                    hostId: tabHostId,
                    servingHostId: HOST_ID,
                  }}
                >
                  <ArtifactRow
                    toolCallId="tool-call-1"
                    artifact={{
                      ...STAMP,
                      artifactId: ARTIFACT_ID,
                      manifest: CAPTURED.manifest,
                    }}
                    fallback={null}
                  />
                </ChatAttachmentScopeContext.Provider>
              </TabHostContext.Provider>
            </EpicViewTabContext.Provider>
          </ChatFindForceTileInstanceIdContext>
        </TooltipProvider>
      </QueryClientProvider>
    </EpicSessionContext.Provider>,
  );
}

function passTime(ms: number): Promise<void> {
  return act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function versionButtonName(): string | null {
  return screen
    .getByRole("button", { name: /HTML version history/ })
    .getAttribute("aria-label");
}

it("moves a chat card on an older version from v3 to v3 of 4 by itself", async () => {
  let landed = false;
  harness.startHost({
    listFiles: () => NO_VERSIONS,
    htmlPages: () => ({
      versions: landed ? [LIVE, CAPTURED] : [CAPTURED],
      nextCursor: null,
      currentVersionNumber: landed ? 4 : null,
    }),
  });
  harness.setHtmlPage(LIVE);
  renderCard(HOST_ID);
  await passTime(100);
  expect(versionButtonName()).toBe("HTML version history: v3");

  landed = true;
  await passTime(60_000);

  expect(versionButtonName()).toBe("HTML version history: v3 of 4");
});

it("numbers a chat card by the peer that serves its page while the chat's computer is suspended", async () => {
  harness.startHost({
    listFiles: () => NO_VERSIONS,
    htmlPages: () => ({
      versions: [LIVE, CAPTURED],
      nextCursor: null,
      currentVersionNumber: 4,
    }),
  });
  harness.setHtmlPage(LIVE);
  renderCard(SUSPENDED_HOST_ID);

  await passTime(100);

  expect(versionButtonName()).toBe("HTML version history: v3 of 4");
});

import type { ReactNode } from "react";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  PersonalArtifactShare,
  UpdateArtifactShareRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import {
  ArtifactTreeSurfaceContext,
  type ArtifactTreeSurface,
} from "@/components/epic-canvas/sidebar/artifact-tree-surface";
import {
  openSeededArtifactStore,
  seededFile,
  seededSpec,
} from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useTabsStore } from "@/stores/tabs/store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  createFixtureSessionHostClient,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * SHARING ONE ARTIFACT, from the production sidebar column: a row's menu, then
 * the Share dialog. The host is a stub that keeps a personal task's sharing of
 * the artifact in memory. `?link=on` starts with the public link on and one
 * person invited, and `?touch` draws the tree as the phone's drawer asks for
 * it.
 *
 * `window.__artifactShareProbe` reads what the stub holds.
 */
declare global {
  interface Window {
    __artifactShareProbe?: { readonly publicUrl: () => string | null };
  }
}

const EPIC_ID = "artifact-share-epic";
const HOST_ID = mockLocalHostEntry.hostId;
const VIEWER_ID = "artifact-share-owner";
const NOW = Date.now();
const SEARCH = new URLSearchParams(window.location.search);
const LINK_ON = SEARCH.get("link") === "on";

useSettingsStore.getState().setTheme("dark");
useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: VIEWER_ID,
    userName: "Owner",
    email: "owner@example.com",
  },
  contextMetadata: { userId: VIEWER_ID, username: "Owner" },
});
recordNegotiatedHostMethods(HOST_ID, [
  "epic.getArtifactShare",
  "epic.updateArtifactShare",
]);

let minted = 0;
function mintUrl(): string {
  minted += 1;
  return `https://example.com/shared/launch-plan-${String(minted)}`;
}

let share: PersonalArtifactShare = {
  audience: "personal",
  publicLinkAvailable: true,
  publicUrl: LINK_ON ? mintUrl() : null,
  commentingEnabled: false,
  invites: LINK_ON ? [{ email: "reviewer@example.com", invitedAt: NOW }] : [],
};
window.__artifactShareProbe = { publicUrl: () => share.publicUrl };

function nextUrl(change: UpdateArtifactShareRequest["publicLink"]) {
  if (change === "on") return share.publicUrl ?? mintUrl();
  if (change === "off") return null;
  if (change === "rotate" && share.publicUrl !== null) return mintUrl();
  return share.publicUrl;
}

function updateShare(
  request: UpdateArtifactShareRequest,
): PersonalArtifactShare {
  const kept = share.invites.filter(
    (invite) => !request.removeInvites.includes(invite.email),
  );
  share = {
    ...share,
    publicUrl: nextUrl(request.publicLink),
    invites: [
      ...kept,
      ...request.addInvites.map((email) => ({ email, invitedAt: NOW })),
    ],
  };
  return share;
}

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "artifact-share",
  extra: {},
});
let sessionRequests = 0;
const SESSION_HOST_CLIENT = createFixtureSessionHostClient({
  queryClient,
  requestId: () => `artifact-share-session-${String(++sessionRequests)}`,
  bearerToken: "tok-1",
  handlers: {
    "epic.getArtifactShare": () => share,
    "epic.updateArtifactShare": updateShare,
  },
});

const SESSION = openSeededArtifactStore(
  EPIC_ID,
  [
    { ...seededSpec("launch-plan", NOW, null), title: "Launch plan" },
    { ...seededSpec("rollout-notes", NOW - 1, null), title: "Rollout notes" },
    seededFile("budget", "budget.pdf", NOW - 2, null),
  ],
  () => Promise.resolve({ hostId: HOST_ID }),
);
getOpenEpicRegistry().acquire(EPIC_ID, () => SESSION);
handleHostIds.set(SESSION, HOST_ID);

const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
useTabsStore.getState().ensurePresent({ kind: "epic", id: VIEW_TAB_ID });
useLeftPanelStore.getState().setActivePanelId(VIEW_TAB_ID, "artifacts");

const SURFACE: ArtifactTreeSurface | null = SEARCH.has("touch")
  ? { onRowActivated: () => undefined, revealRowControls: true }
  : null;

export function Page(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicSessionHostClientContext value={SESSION_HOST_CLIENT}>
          <EpicViewTabContext value={VIEW_TAB_ID}>
            <TabHostContext value={HOST_ID}>
              <RootDndProvider>
                <div className="flex h-safe-dvh w-full bg-canvas text-canvas-foreground">
                  <ArtifactTreeSurfaceContext value={SURFACE}>
                    <EpicSidebarColumn
                      epicId={EPIC_ID}
                      tabId={VIEW_TAB_ID}
                      side="left"
                    />
                  </ArtifactTreeSurfaceContext>
                  <main className="min-w-0 flex-1" />
                </div>
              </RootDndProvider>
            </TabHostContext>
          </EpicViewTabContext>
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <Page />);

import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { CommandPaletteShell } from "@/components/command-palette/command-palette-shell";
import { PaletteRootList } from "@/components/command-palette/command-palette";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatTitleSearchHit } from "@traycer/protocol/host/epic/chat-title-search";
import {
  handleHostClients,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { CommandContext } from "@/lib/commands/types";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  createFixtureSessionHostClient,
  openFixtureSessionAtHost,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * THE COMMAND PALETTE LISTING A TASK'S BOTS.
 *
 * The real `CommandPaletteShell`, open, over a task whose session is
 * registered: two live bots and one archived bot. A capable peer also
 * returns archived titles over the normal ranked search route.
 * `browser-tests/palette-task-bots.spec.ts` types part of a name.
 */
const EPIC_ID = "palette-task-bots-epic";
const HOST_ID = mockLocalHostEntry.hostId;
const queryClient = createPageQueryClient();
const mode = new URLSearchParams(window.location.search).get("peer");
const supportsSearch = mode === "search";
const heldChunk = Promise.withResolvers<void>();
window.addEventListener("fixture:release-title-search", () =>
  heldChunk.resolve(),
);
let calls = 0;
const olderHits: ChatTitleSearchHit[] = Array.from(
  { length: 27 },
  (_, index) => ({
    chatId: index === 0 ? "pb-old" : `planner-${String(index)}`,
    ownerUserId: "fixture-owner",
    originHostId: HOST_ID,
    title: index === 0 ? "Retired planner" : `Retired planner ${String(index)}`,
    createdAt: 100 - index,
    updatedAt: 100 - index,
    archived: true,
    match: "contains",
    role: "bot",
    parentChatId: null,
    threadOf: null,
  }),
);
let request = 0;
const titleClient = createFixtureSessionHostClient({
  queryClient,
  requestId: () => `palette-title-${String(++request)}`,
  bearerToken: "fixture-token",
  handlers: {
    "epic.searchChatTitles": async ({ text, scan, after }) => {
      document.documentElement.dataset.titleSearchCalls = String(++calls);
      if (text === "interrupted") return { kind: "incomplete" };
      if (text !== "planner")
        return { kind: "chunk", hits: [], nextScan: null };
      if (after !== null)
        return { kind: "chunk", hits: olderHits.slice(25), nextScan: null };
      if (scan === null)
        return { kind: "chunk", hits: olderHits.slice(2), nextScan: "second" };
      await heldChunk.promise;
      return { kind: "chunk", hits: olderHits.slice(0, 2), nextScan: null };
    },
  },
});
recordNegotiatedHostManifest(
  HOST_ID,
  supportsSearch ? { "epic.searchChatTitles": { major: 1, minor: 0 } } : {},
);

const META: EarlyMetaEpic = {
  epicLight: {
    id: EPIC_ID,
    title: "Task",
    initialUserPrompt: "",
    ticketCount: 0,
    specCount: 0,
    storyCount: 0,
    reviewCount: 0,
    status: "open",
    createdAt: 0,
    updatedAt: 0,
    createdBy: "u",
    version: "1",
  },
  permissionRole: "editor",
  repos: [],
  workspaces: [],
  repoMapping: [],
  workspaceFolders: [],
  unresolvedRepos: [],
};

const session = openFixtureSessionAtHost(
  {
    epicId: EPIC_ID,
    userId: titleClient.getRequestContextUserId(),
    context: META,
  },
  HOST_ID,
);
handleHostIds.set(session, HOST_ID);
handleHostClients.set(session, titleClient);

function bot(id: string, title: string, archivedAt: number | null) {
  return chatProjection(id, {
    title,
    hostId: HOST_ID,
    userId: session.userId,
    chatKind: "bot",
    archivedAt,
  });
}

const CHATS = [
  bot("pb-docs", "Docs writer", null),
  bot("pb-release", "Release helper", null),
  bot("pb-old", "Retired planner", Date.now() - 86_400_000),
];

session.store.setState({
  chats: {
    allIds: CHATS.map((chat) => chat.id),
    byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
  },
});

const ctx: CommandContext = {
  pathname: "/",
  router: {
    getPathname: () => "/",
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  },
  activeTabId: null,
  activeEpicId: EPIC_ID,
  focusedComposerKind: null,
  targetGroupId: null,
};

const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "palette-task-bots",
  extra: {},
});

export function Fixture(): ReactElement {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <TooltipProvider>
        <CommandPaletteShell ctx={ctx} RootList={PaletteRootList} />
      </TooltipProvider>
    </FixtureProviders>
  );
}

useCommandPaletteStore.setState({
  open: true,
  query: "",
  recentIds: [],
  pinnedIds: [],
});

const root = document.querySelector("#root");
if (root === null) throw new Error("palette task bots fixture root missing");
createRoot(root).render(<Fixture />);

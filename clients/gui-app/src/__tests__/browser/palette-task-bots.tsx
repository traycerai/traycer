import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient } from "@tanstack/react-query";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import {
  CommandPaletteShell,
  RootView,
  type PaletteRootListProps,
} from "@/components/command-palette/command-palette-shell";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useCommandItems } from "@/lib/commands/use-command-items";
import type { CommandContext } from "@/lib/commands/types";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE COMMAND PALETTE LISTING A TASK'S BOTS.
 *
 * The real `CommandPaletteShell`, open, over a task whose session is
 * registered: two live bots and one archived bot. The root list reads the
 * palette's own `useCommandItems`, as the app's palette does, and hands its
 * rows to `RootView`, so the registration, the "Bots" heading, the filtering
 * and the row come from the product.
 * `browser-tests/palette-task-bots.spec.ts` types part of a name.
 */
const EPIC_ID = "palette-task-bots-epic";
const HOST_ID = "palette-task-bots-host";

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

const session = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: META,
});

function bot(id: string, title: string, archivedAt: number | null) {
  return chatProjection(id, {
    title,
    hostId: HOST_ID,
    userId: null,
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

function BotsList(props: PaletteRootListProps): ReactElement {
  const { items, loading } = useCommandItems(ctx);
  return <RootView {...props} items={items} loading={loading} />;
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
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
        <CommandPaletteShell ctx={ctx} RootList={BotsList} />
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

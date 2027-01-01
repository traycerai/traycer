import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { StripNotifications } from "@/components/layout/tabs/side-strip/side-strip-nav-rows";
import { MobileNotificationsButton } from "@/components/notifications/mobile-notifications-button";
import { NotificationsMobileSheet } from "@/components/notifications/notifications-mobile-sheet";
import { Toaster } from "@/components/ui/sonner";
import { useMobileHeaderActive } from "@/components/layout/header/use-mobile-header-active";
import type { CommentNotice } from "@/lib/notifications/comment-notice";
import { displayNotificationRows } from "@/lib/notifications/notification-display";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
} from "@/stores/notifications/host-notifications-store";
import { rowFromHostEntry } from "@/stores/notifications/merged-notifications";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import { FIXTURE_ORGANIZATION_OWNER_ID } from "./organization-seed";
import { ViewerContext } from "./viewer-context";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * COMMENT NOTIFICATIONS AND THE NAME OF THEIR ARTIFACT, in real Chrome.
 *
 * The real bell with its list, a popover on a desktop and a sheet on a phone,
 * and the real toasts, about one comment event each. Every title is asked for
 * and held back until `__commentTitles.answer()`.
 * `__commentTitles.showToast(id)` raises the toast of one of them.
 */

const TITLES: Readonly<Record<string, string | null>> = {
  menu: "Winter menu",
  plan: "Opening hours, staffing and deliveries for every branch between the holidays and the end of January",
  board: "Checkout flow",
  file: "Price list.pdf",
  closed: null,
};

interface CommentTitlesProbe {
  readonly answer: () => void;
  readonly showToast: (id: string) => void;
}

declare global {
  interface Window {
    __commentTitles?: CommentTitlesProbe;
  }
}

const NOW = Date.now();
const MINUTE = 60_000;

type CommentEntryKind = Extract<
  HostNotificationFeedEntry["kind"],
  `collab.comment.${string}` | `collab.thread.${string}`
>;

function entry(
  id: string,
  minutesAgo: number,
  kind: CommentEntryKind,
  comment: Pick<CommentNotice, "kind" | "artifactType" | "actorName">,
): HostNotificationFeedEntry {
  return {
    id,
    sourceRef: null,
    epicId: "task",
    chatId: null,
    severity: "info",
    readAt: minutesAgo > 60 ? NOW : null,
    kind,
    outcome: "completed",
    updatedAt: NOW - minutesAgo * MINUTE,
    payload: {
      ...comment,
      epicId: "task",
      artifactId: id,
      threadId: `thread-${id}`,
    },
  };
}

const ENTRIES: readonly HostNotificationFeedEntry[] = [
  entry("menu", 2, "collab.comment.added", {
    kind: "collab_comment_added",
    artifactType: "spec",
    actorName: "dana",
  }),
  entry("plan", 9, "collab.thread.created", {
    kind: "collab_thread_created",
    artifactType: "html",
    actorName: "dana",
  }),
  entry("closed", 25, "collab.comment.added", {
    kind: "collab_comment_added",
    artifactType: "spec",
    actorName: "sam",
  }),
  entry("board", 70, "collab.thread.resolved", {
    kind: "collab_thread_resolved",
    artifactType: "canvas",
    actorName: "dana",
  }),
  entry("file", 95, "collab.thread.deleted", {
    kind: "collab_thread_deleted",
    artifactType: "file",
    actorName: "sam",
  }),
];

useAuthStore.getState().setSignedIn(
  {
    userId: FIXTURE_ORGANIZATION_OWNER_ID,
    userName: "Ada Lovelace",
    email: "ada@example.com",
    avatarUrl: null,
  },
  { userId: FIXTURE_ORGANIZATION_OWNER_ID, username: "ada" },
  [],
);

useHostNotificationsStore.getState().applySnapshot({
  attention: { entries: [], nextCursor: null },
  recent: { entries: [...ENTRIES], nextCursor: null },
  summary: { unreadCount: 3, attentionCount: 0 },
});

const answered = Promise.withResolvers<void>();

// A toast renders only in a focused window; a headless page reports none.
document.hasFocus = () => true;

window.__commentTitles = {
  answer: () => {
    answered.resolve();
  },
  showToast: (id) => {
    const shown = ENTRIES.find((candidate) => candidate.id === id);
    if (shown === undefined) throw new Error(`no comment ${id}`);
    displayNotificationRows(
      [rowFromHostEntry(shown)],
      {
        showNotification: () => Promise.resolve("presented"),
        playChime: () => undefined,
        onToastClick: () => undefined,
        notifies: () => true,
      },
      null,
    );
  },
};

/** The titles come from the server pool, so the page's build has one. */
class PoolRunnerHost extends MockRunnerHost {
  override readonly poolBaseUrl = "wss://pool.test.invalid/v1/session";
}

const queryClient = createPageQueryClient();
const runnerHost = new PoolRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "comment-notification-titles",
  extra: {
    "epic.getArtifactTitles": async ({ artifacts }) => {
      await answered.promise;
      return {
        titles: artifacts.map((artifact) => ({
          ...artifact,
          title: TITLES[artifact.artifactId] ?? null,
        })),
      };
    },
  },
});

function Bell(): ReactNode {
  return useMobileHeaderActive() ? (
    <header className="flex items-center justify-end p-3">
      <MobileNotificationsButton />
      <NotificationsMobileSheet />
    </header>
  ) : (
    <ColumnEdgeContext.Provider value="left">
      <nav className="relative flex h-full w-60 shrink-0 flex-col gap-1 p-2">
        <StripNotifications />
      </nav>
    </ColumnEdgeContext.Provider>
  );
}

/** As in the app, the toasts are drawn beside the host runtime, not inside it. */
export function Page(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <Toaster />
      </RunnerHostProvider>
      <FixtureProviders
        queryClient={queryClient}
        runnerHost={runnerHost}
        messengerFactory={messengerFactory}
      >
        <ViewerContext>
          <div className="h-safe-dvh bg-background text-foreground">
            <Bell />
          </div>
        </ViewerContext>
      </FixtureProviders>
    </QueryClientProvider>
  );
}

mountFixturePage(Page);

import { type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import type { HostNotificationsCloudFeedRowV113 } from "@traycer/protocol/host/notifications/contracts";
import { NotificationRow } from "@/components/notifications/notification-row";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import {
  cloudNotificationFeedId,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import { MOVE_ID } from "@/lib/task-move/__tests__/task-move-fixtures";

/**
 * THE TASK MOVE'S TWO NOTICES, as the real bell rows draw them from the
 * cloud feed: a team's request to take a task (unread, waiting for an
 * answer) and the end of a move, one row per end reason. `?theme=dark`.
 */
const THEME = new URLSearchParams(window.location.search).get("theme");
if (THEME === "dark" || THEME === "light") {
  useSettingsStore.getState().setTheme(THEME);
}

const NOW = Date.now();
const END_REASONS = [
  "moved",
  "cancelled",
  "declined",
  "expired",
  "auto-cancelled",
] as const;

type CloudEntry = HostNotificationsCloudFeedRowV113["entry"];

function entryBase(id: string, minutesAgo: number) {
  return {
    id,
    updatedAt: NOW - minutesAgo * 60_000,
    readAt: null,
    sourceRef: null,
    outcome: "completed" as const,
    epicId: "task-checkout",
    chatId: null,
  };
}

function cloudRow(entry: CloudEntry): HostNotificationsCloudFeedRowV113 {
  return {
    entryId: entry.id,
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: entry.id,
    entry,
    presentation: {
      epicTitle: "Checkout latency regression",
      chatTitle: null,
    },
  };
}

const ROWS: ReadonlyArray<HostNotificationsCloudFeedRowV113> = [
  cloudRow({
    ...entryBase("move-requested", 1),
    kind: "task.move.requested",
    severity: "needs_action",
    payload: { kind: "task_move_requested", moveId: MOVE_ID },
  }),
  ...END_REASONS.map((endReason, index) =>
    cloudRow({
      ...entryBase(`move-ended-${endReason}`, 5 + index * 30),
      kind: "task.move.ended",
      severity: "info",
      payload: {
        kind: "task_move_ended",
        to: "team",
        endReason,
        readerLostAccess: false,
      },
    }),
  ),
];

useCloudNotificationsStore.setState({
  rows: Object.fromEntries(
    ROWS.map((row) => [cloudNotificationFeedId(row.entryId), row]),
  ),
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-move-notices",
  extra: {},
});

export function Page(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <NotificationFeedModeContext.Provider value="cloud">
        <div className="min-h-dvh w-full bg-background p-6">
          <div className="w-full max-w-md rounded-xl bg-popover text-popover-foreground ring-1 ring-foreground/10">
            <ul data-testid="task-move-notices">
              {ROWS.map((row) => (
                <NotificationRow
                  key={row.entryId}
                  feedId={cloudNotificationFeedId(row.entryId)}
                  highlightRelocation={false}
                  onActivate={() => undefined}
                  onAcknowledge={() => undefined}
                  virtual={undefined}
                />
              ))}
            </ul>
          </div>
        </div>
      </NotificationFeedModeContext.Provider>
    </FixtureProviders>
  );
}

mountFixturePage(Page);

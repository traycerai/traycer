import { useEffect, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabStripIndicatorScope } from "@/components/layout/tabs/tab-strip-indicator-scope";
import { useHeaderTabIndicators } from "@/components/layout/tabs/header-tab-presentation";
import {
  MobileStripFormContext,
  type MobileStripForm,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { TaskListChatIndicatorScope } from "@/components/layout/tabs/side-strip/task-summary-bots";
import { useStripDiscoveryDemand } from "@/components/layout/tabs/side-strip/use-strip-discovery-demand";
import {
  HOST_A,
  HOST_B,
  resetTaskIndicatorChatsHosts,
  taskIndicatorChatsHosts,
} from "@/components/notifications/__tests__/chat-indicator-host-scopes-state";
import {
  fetchesSettled,
  lit,
} from "@/components/notifications/__tests__/chat-indicator-host-scopes-fixture";
import { useTaskLookups } from "@/hooks/chats/use-task-chat-lookups";
import { LOOKUP_VIEWER } from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { HeaderTab } from "@/stores/tabs/types";
import {
  ARCHIVED,
  arrangeDiscovery,
  BOT,
  ownedChat,
  DISCOVERY_EPIC,
  DISCOVERY_TAB_ID,
  listedChats,
  resetDiscoveryState,
  VISIBLE,
  type Arranged,
} from "@/hooks/chats/__tests__/task-indicator-discovery-fixture";
import { useStripTaskAgents, type StripTaskAgents } from "../strip-task-agents";
import { useStripTaskGroup, type StripTaskGroup } from "../strip-task-group";
import { epicTab } from "./strip-sections-fixture";

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { ...actual, useHostBinding: state.fixtureHostBinding };
});
vi.mock("@/hooks/host/use-host-directory-reading", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-reading")
    >();
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { ...actual, useHostDirectoryReading: state.fixtureDirectoryReading };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { useHostClientForHostId: state.fixtureClientForHostId };
});
vi.mock("@/hooks/host/use-notifications-serving-host-entry", async () => {
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { useNotificationsServingHostId: () => state.servingHost.value };
});
vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/lib/notifications/notification-feed-mode")
    >();
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return {
    ...actual,
    useNotificationFeedMode: () => state.feedMode.value,
    useNotificationFeedModeSettling: () => false,
  };
});

const HOST_C = "host-c";

const TAB: HeaderTab = {
  ...epicTab(DISCOVERY_EPIC),
  id: DISCOVERY_TAB_ID,
  hostId: HOST_A,
};
const TABS: ReadonlyArray<HeaderTab> = [TAB];

type Form = "phone" | "desktop";

interface Seen {
  agents: StripTaskAgents;
  group: StripTaskGroup | null;
}
const seen: { current: Seen | null } = { current: null };
let arranged: Arranged | null = null;

function lookupStore() {
  if (arranged === null) throw new Error("No arrangement is mounted");
  return arranged.session.store;
}

function Reads(): ReactNode {
  const agents = useStripTaskAgents(DISCOVERY_EPIC);
  const group = useStripTaskGroup(TAB, true, null);
  useEffect(() => {
    seen.current = { agents, group };
  });
  useTaskLookups(lookupStore());
  return null;
}

/** The phone strip's rows register the tabs' hosts only. */
function PhoneRows(): ReactNode {
  useStripDiscoveryDemand(TABS, false);
  return <Reads />;
}

function Strip(props: { readonly form: Form }): ReactNode {
  const indicators = useHeaderTabIndicators(TABS);
  return (
    <TabStripIndicatorScope indicators={indicators}>
      {props.form === "phone" ? (
        <PhoneRows />
      ) : (
        <TaskListChatIndicatorScope epicIds={[DISCOVERY_EPIC]} tabs={TABS}>
          <Reads />
        </TaskListChatIndicatorScope>
      )}
    </TabStripIndicatorScope>
  );
}

const MOBILE_FORM: Record<Form, MobileStripForm | null> = {
  phone: "expanded",
  desktop: null,
};

function mountStrip(
  form: Form,
  listed: ReadonlyArray<ChatProjection>,
): Arranged {
  const ready = arrangeDiscovery({
    coverage: "unarchived",
    chats: [...listed, ownedChat("bot-on-b", HOST_B, { chatKind: "bot" })],
    hostIds: [HOST_A, HOST_B, HOST_C],
    rows: [
      [
        HOST_A,
        {
          [ARCHIVED]: lit({ unreadFailure: true }),
          [VISIBLE]: lit({ unreadFailure: true }),
        },
      ],
    ],
  });
  arranged = ready;
  ready.lookup.taskHostsAnswer = () => ({
    hosts: [
      {
        hostId: HOST_C,
        label: null,
        principal: { kind: "user", id: LOOKUP_VIEWER },
        reach: "same_principal",
        sandboxEnd: null,
      },
    ],
  });
  render(
    <QueryClientProvider client={ready.harness.queryClient}>
      <EpicSessionHostClientContext.Provider
        value={ready.lookup.transport.client}
      >
        <EpicSessionContext.Provider value={ready.session}>
          <MobileStripFormContext.Provider value={MOBILE_FORM[form]}>
            <Strip form={form} />
          </MobileStripFormContext.Provider>
        </EpicSessionContext.Provider>
      </EpicSessionHostClientContext.Provider>
    </QueryClientProvider>,
  );
  return ready;
}

function current(): Seen {
  if (seen.current === null) throw new Error("the strip has not rendered");
  return seen.current;
}

function agentsOf(): Array<readonly [string, string]> {
  return current().agents.agents.map((agent) => [agent.id, agent.status]);
}

afterEach(() => {
  cleanup();
  seen.current = null;
  resetDiscoveryState(arranged);
  arranged = null;
  resetTaskIndicatorChatsHosts();
});

describe("an archived worker's unread failure in the Activity strip under unarchived coverage", () => {
  it.each<{
    readonly form: Form;
    readonly asked: readonly string[];
    readonly taskHostsReads: readonly string[];
  }>([
    { form: "phone", asked: [HOST_A], taskHostsReads: [] },
    {
      form: "desktop",
      asked: [HOST_C, HOST_A, HOST_B],
      taskHostsReads: [DISCOVERY_EPIC],
    },
  ])(
    "$form strip: the host names the archived worker, it is read once, and the strip lists it as failed",
    async ({ form, asked, taskHostsReads }) => {
      taskIndicatorChatsHosts.answers.set(HOST_A, () => ({
        kind: "chats",
        chatIds: [ARCHIVED],
      }));
      const ready = mountStrip(form, listedChats("unarchived", HOST_A));

      await waitFor(() => {
        expect(agentsOf()).toEqual([
          [VISIBLE, "failed"],
          [ARCHIVED, "failed"],
        ]);
      });
      await fetchesSettled(ready.harness.queryClient);
      expect(ready.lookup.requests).toEqual([[ARCHIVED]]);
      expect(
        [
          ...new Set(taskIndicatorChatsHosts.requests.map((r) => r.hostId)),
        ].sort(),
      ).toEqual([...asked].sort());
      expect(ready.lookup.taskHostsRequests).toEqual(taskHostsReads);
      expect(current().group?.disclosure).not.toBeNull();
    },
  );

  it.each<Form>(["phone", "desktop"])(
    "%s strip: an archived worker that is the task's only agent makes the task expandable once the host names it",
    async (form) => {
      const named: { release: () => void } = { release: () => undefined };
      const gate = new Promise<void>((resolve) => {
        named.release = resolve;
      });
      taskIndicatorChatsHosts.answers.set(HOST_A, async () => {
        await gate;
        return { kind: "chats", chatIds: [ARCHIVED] };
      });
      const ready = mountStrip(form, [
        ownedChat(BOT, HOST_A, { chatKind: "bot" }),
      ]);
      await waitFor(() => {
        expect(taskIndicatorChatsHosts.requests).not.toEqual([]);
      });

      expect(agentsOf()).toEqual([]);
      expect(current().group?.disclosure ?? null).toBeNull();

      named.release();
      await waitFor(() => {
        expect(agentsOf()).toEqual([[ARCHIVED, "failed"]]);
      });
      await fetchesSettled(ready.harness.queryClient);
      expect(ready.lookup.requests).toEqual([[ARCHIVED]]);
      expect(current().group?.disclosure).not.toBeNull();
    },
  );

  it("a task whose list covers every chat lists both workers without asking a host which chats light", async () => {
    const ready = arrangeDiscovery({
      coverage: "whole",
      chats: listedChats("whole", HOST_A),
      hostIds: [HOST_A],
      rows: [
        [
          HOST_A,
          {
            [BOT]: lit({}),
            [ARCHIVED]: lit({ unreadFailure: true }),
            [VISIBLE]: lit({ unreadFailure: true }),
          },
        ],
      ],
    });
    arranged = ready;
    render(
      <QueryClientProvider client={ready.harness.queryClient}>
        <EpicSessionHostClientContext.Provider
          value={ready.lookup.transport.client}
        >
          <EpicSessionContext.Provider value={ready.session}>
            <MobileStripFormContext.Provider value="expanded">
              <Strip form="phone" />
            </MobileStripFormContext.Provider>
          </EpicSessionContext.Provider>
        </EpicSessionHostClientContext.Provider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(agentsOf()).toEqual([
        [VISIBLE, "failed"],
        [ARCHIVED, "failed"],
      ]);
    });
    expect(taskIndicatorChatsHosts.requests).toEqual([]);
    expect(current().group?.disclosure).not.toBeNull();
  });
});

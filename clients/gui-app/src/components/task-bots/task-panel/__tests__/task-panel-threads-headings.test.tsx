/**
 * The bot group headings in the Threads panel: a bot's mascot leads its name,
 * in the bot's saved look for the person's own bots and the look its id gives
 * for a teammate's. The real tab over a real open-epic store.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { TaskPanelThreadsTab } from "../task-panel-threads-tab";
import { teammateTaskBots } from "../teammate-task-chats";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import { useOpenTaskBots } from "../use-task-bots";
import { TeammateTaskBotsContext } from "../use-teammate-task-bots";

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({
    getActiveHostId: () => "host-a",
    onChange: () => () => undefined,
  }),
}));
vi.mock("@/hooks/host/use-older-host-update", () => ({
  useOlderHostUpdate: () => ({
    update: () => undefined,
    pending: false,
    writable: true,
    remotePending: false,
    remoteRequired: false,
    remoteRequested: false,
    localStatus: null,
    failure: null,
  }),
}));
vi.mock("@/hooks/host/use-host-provisioning-progress", () => ({
  useHostProvisioningProgress: () => null,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const EPIC_ID = "epic-threads-headings";
const HOST = "host-a";
const ME = "me";
const TAB = "tab-1";
const OWN_BOT_ID = "own-bot";
const THEIR_BOT_ID = "their-bot";

const SAVED_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#e5484d",
};

function cloudRow(
  chatId: string,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: "dana-user" },
    ownerHostId: "dana-host",
    createdAt: 100,
    visibility: "task",
    title: `Title of ${chatId}`,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 200,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    ...extra,
  };
}

const TEAMMATE_CHATS = [
  cloudRow(THEIR_BOT_ID, { chatKind: "bot" }),
  cloudRow("their-thread", { chatKind: "thread", threadOf: THEIR_BOT_ID }),
];

const MASCOT_SVG = 'svg[data-slot="bot-mascot"]';

function Tab(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return <TaskPanelThreadsTab epicId={EPIC_ID} tabId={TAB} bots={bots} />;
}

function renderThreadsTab(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TooltipsSuppressedProvider value={false}>
          <EpicSessionContext
            value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}
          >
            <TeammateTaskBotsContext
              value={teammateTaskBots(TEAMMATE_CHATS, {
                statesKinds: true,
                artifactIds: [],
              })}
            >
              <TaskPanelDrawerContext value={null}>
                <Tab />
              </TaskPanelDrawerContext>
            </TeammateTaskBotsContext>
          </EpicSessionContext>
        </TooltipsSuppressedProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "All threads" }));
  });
}

/** The mascot drawn in the heading just before `label`, or `null`. */
function mascotBefore(label: string, chatId: string): Element | null {
  const lead = screen.getByText(label).previousElementSibling;
  return lead === null
    ? null
    : lead.querySelector(`[data-testid="bot-mascot-${chatId}"]`);
}

/** What `BotMascot` draws for `chatId` in `appearance`, as markup. */
function drawnMascot(
  chatId: string,
  appearance: ChatAppearance | null,
): string {
  const host = document.body.appendChild(document.createElement("div"));
  render(<BotMascot chatId={chatId} appearance={appearance} />, {
    container: host,
  });
  const drawn = host.querySelector(MASCOT_SVG);
  if (drawn === null) throw new Error("the mascot drew no svg");
  const markup = drawn.outerHTML;
  host.remove();
  return markup;
}

beforeEach(() => {
  useTaskPanelStore.setState({ threadFilterByTabId: {} });
  warmEpic(EPIC_ID, [
    chatProjection(OWN_BOT_ID, {
      title: "Release helper",
      chatKind: "bot",
      userId: ME,
      hostId: HOST,
      appearance: SAVED_LOOK,
    }),
    chatProjection("own-thread", {
      title: "A thread of mine",
      chatKind: "thread",
      threadOf: OWN_BOT_ID,
      userId: ME,
      hostId: HOST,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  act(() => {
    handle.store.setState({ snapshotLoaded: true });
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("the Threads panel's bot group headings", () => {
  it("lead the person's own bot's name with its mascot in its saved look", () => {
    renderThreadsTab();

    const mascot = mascotBefore("Release helper", OWN_BOT_ID);
    expect(mascot).not.toBeNull();
    const drawn = mascot?.querySelector(MASCOT_SVG)?.outerHTML;
    cleanup();
    expect(drawn).toBe(drawnMascot(OWN_BOT_ID, SAVED_LOOK));
    expect(drawn).not.toBe(drawnMascot(OWN_BOT_ID, null));
  });

  it("lead a teammate's bot's name with the mascot its id gives it", () => {
    renderThreadsTab();

    const mascot = mascotBefore("Title of their-bot", THEIR_BOT_ID);
    expect(mascot).not.toBeNull();
    const drawn = mascot?.querySelector(MASCOT_SVG)?.outerHTML;
    cleanup();
    expect(drawn).toBe(drawnMascot(THEIR_BOT_ID, null));
  });
});

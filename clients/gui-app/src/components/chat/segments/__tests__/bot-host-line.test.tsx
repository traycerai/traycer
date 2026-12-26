import "../../../../../__tests__/test-browser-apis";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { waitedIncidents } from "@/components/chat/__tests__/incident-fixtures";
import {
  BotHostLine,
  ChangeHostButton,
} from "@/components/chat/segments/bot-host-line";
import {
  TriggerProposalContext,
  type TriggerProposalSession,
} from "@/components/chat/segments/trigger-proposal-context";
import { WaitedEventsCard } from "@/components/chat/segments/waited-events-card";
import { DetailedBotContext } from "@/components/courier/detailed-bot-context";
import {
  BOT,
  endTriggersTest,
  startTriggersTest,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  computer,
  offline,
  personalSandbox,
  SOURCE_HOST_ID,
} from "@/hooks/chats/__tests__/chat-move-hosts-fixture";
import { listedComputerReading } from "@/lib/host/test-support/listed-computer-entries";
import { HostDirectoryReadingContext } from "@/hooks/host/use-host-directory-reading";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useChangeHostDialogStore } from "@/stores/chats/change-host-dialog-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));

const SENTENCE =
  "I only answer while Old Mac is on. Incidents wait until it’s back.";
const OWN_BOT = { ...BOT, botOwnerKey: "user-1" };
const READ_AT = Date.now();
const WAITED = waitedIncidents(READ_AT);

let epic: OpenedStoreForTest;

interface Drawing {
  readonly entries: readonly HostDirectoryEntry[];
  readonly role: "editor" | null;
  readonly bot: TriggerProposalSession["bot"];
  readonly Part: ComponentType<{ readonly session: TriggerProposalSession }>;
}

function Line(props: { readonly session: TriggerProposalSession }): ReactNode {
  return <BotHostLine session={props.session} waiting="Incidents" />;
}

function Waited(props: {
  readonly session: TriggerProposalSession;
}): ReactNode {
  return (
    <TooltipProvider>
      <TriggerProposalContext value={props.session}>
        <WaitedEventsCard blockId="waited-1" waited={WAITED} readAt={READ_AT} />
      </TriggerProposalContext>
    </TooltipProvider>
  );
}

function draw({ entries, role, bot, Part }: Drawing): void {
  epic.store.setState({ permissionRole: role });
  const session: TriggerProposalSession = {
    bot,
    hostId: SOURCE_HOST_ID,
    tabId: "tab-1",
    canEdit: true,
    publishedCopy: false,
    connecting: false,
    connect: () => undefined,
    confirmation: () => null,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <HostDirectoryReadingContext value={listedComputerReading(entries)}>
        <EpicSessionContext value={epic}>
          <DetailedBotContext
            value={{
              chatId: bot.botChatId,
              botChatId: bot.botChatId,
              botName: "Incident triage",
            }}
          >
            <Part session={session} />
          </DetailedBotContext>
        </EpicSessionContext>
      </HostDirectoryReadingContext>
    </QueryClientProvider>,
  );
}

const MAC = computer(SOURCE_HOST_ID, "Old Mac");
const OWN = {
  entries: [MAC],
  role: "editor",
  bot: OWN_BOT,
  Part: Line,
} as const;

beforeEach(() => {
  startTriggersTest();
  epic = openStoreForTest({
    epicId: BOT.taskId,
    userId: "user-1",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
});

afterEach(() => {
  cleanup();
  epic.dispose();
  useChangeHostDialogStore.setState(
    useChangeHostDialogStore.getInitialState(),
    true,
  );
  endTriggersTest();
});

describe("the line about the bot's computer", () => {
  it("opens Change host for this bot's chat", () => {
    draw(OWN);

    screen.getByText(SENTENCE);
    fireEvent.click(screen.getByRole("button", { name: "Change host" }));

    expect(useChangeHostDialogStore.getState().byTabId["tab-1"]).toEqual({
      chat: {
        epicId: OWN_BOT.taskId,
        tabId: "tab-1",
        chatId: OWN_BOT.botChatId,
        sourceHostId: SOURCE_HOST_ID,
        sourceOwnerUserId: OWN_BOT.botOwnerKey,
      },
      name: "Incident triage",
      pickedHostId: null,
      mobileTarget: null,
    });
  });

  it("still offers Change host while the computer is offline", () => {
    draw({ ...OWN, entries: [offline(MAC)] });

    screen.getByText(SENTENCE);
    screen.getByRole("button", { name: "Change host" });
  });

  it.each([
    { name: "someone who may not edit the task", role: null, bot: OWN_BOT },
    { name: "an editor who may not move the bot", role: "editor", bot: BOT },
  ] as const)("says it to $name without a button", ({ role, bot }) => {
    draw({ ...OWN, role, bot });

    screen.getByText(SENTENCE);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    {
      name: "a sandbox",
      entries: [personalSandbox(SOURCE_HOST_ID, "Box", "awake")],
    },
    { name: "a computer that isn't known", entries: [] },
  ])("says nothing for $name", ({ entries }) => {
    draw({ ...OWN, entries });

    expect(screen.queryByText(/I only answer/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers the button alone on a computer, never on a sandbox", () => {
    draw({ ...OWN, Part: ChangeHostButton });
    screen.getByRole("button", { name: "Change host" });
    expect(screen.queryByText(/I only answer/)).toBeNull();
    cleanup();

    draw({
      ...OWN,
      entries: [personalSandbox(SOURCE_HOST_ID, "Box", "awake")],
      Part: ChangeHostButton,
    });
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("the button under the list of what waited", () => {
  it("opens Change host for this bot's chat, below the list", () => {
    draw({ ...OWN, Part: Waited });
    const list = screen.getByRole("group", {
      name: "PagerDuty incidents that waited",
    });
    const button = screen.getByRole("button", { name: "Change host" });

    expect(list.compareDocumentPosition(button)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    fireEvent.click(button);
    expect(
      useChangeHostDialogStore.getState().byTabId["tab-1"]?.chat,
    ).toMatchObject({
      chatId: OWN_BOT.botChatId,
      sourceHostId: SOURCE_HOST_ID,
    });
  });

  it("is not there for someone who may not move the bot", () => {
    draw({ ...OWN, bot: BOT, Part: Waited });

    screen.getByRole("group", { name: "PagerDuty incidents that waited" });
    expect(screen.queryByRole("button", { name: "Change host" })).toBeNull();
  });
});

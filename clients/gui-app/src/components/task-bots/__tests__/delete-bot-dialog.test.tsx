import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { DeleteBotDialog } from "@/components/task-bots/delete-bot-dialog";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  signIn,
  signOut,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import {
  BOT_OWNER,
  createRulesServer,
  createSpine,
  emptyChatRecords,
  mountBotTask,
  nameOnly,
  rulesQueryClient,
  webhookRule,
  type RulesServer,
  ownJiraApp,
} from "@/components/task-bots/__tests__/bot-rules-test-support";
import { useBotLeavingStore } from "@/stores/task-bots/bot-leaving-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** The Delete bot confirm: what it says goes with the bot. */

const spineRef = vi.hoisted<{ value: HostClient<HostRpcRegistry> | null }>(
  () => ({ value: null }),
);

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => {
    if (spineRef.value === null) throw new Error("no host client");
    return spineRef.value;
  },
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
}));

const TASK_ID = "delete-bot-task";
const BOT_ID = "delete-bot-bot";
const WORKER_ID = "delete-bot-worker";
const HOST_ID = mockLocalHostEntry.hostId;

const BOT = chatProjection(BOT_ID, {
  title: "Release helper",
  hostId: HOST_ID,
  userId: BOT_OWNER,
  chatKind: "bot",
});
const WORKER = chatProjection(WORKER_ID, {
  title: "Notes worker",
  hostId: HOST_ID,
  userId: BOT_OWNER,
  parentId: BOT_ID,
});

beforeEach(() => {
  signIn(BOT_OWNER);
});

afterEach(() => {
  cleanup();
  signOut();
  useBotLeavingStore.setState({ leaving: {} });
});

function mountDialog(
  chats: ReadonlyArray<ChatProjection>,
  server: RulesServer,
  onDeleted: () => void,
): void {
  const queryClient = rulesQueryClient();
  const spine = createSpine(queryClient, {
    "epic.deleteChat": () => ({
      deleted: true,
      publicationChatId: null,
      outcome: "applied" as const,
    }),
    "epic.listChatRecords": emptyChatRecords,
  });
  spineRef.value = spine;
  mountBotTask({
    taskId: TASK_ID,
    chats,
    queryClient,
    spine,
    server,
    dialog: (
      <DeleteBotDialog
        epicId={TASK_ID}
        bot={BOT}
        onOpenChange={() => undefined}
        onDeleted={onDeleted}
        returnFocusTo={null}
        onFocusReturnComplete={undefined}
        onPresent={undefined}
      />
    ),
  });
}

function confirmButton(): HTMLButtonElement {
  return screen.getByTestId<HTMLButtonElement>("confirm-action");
}

describe("<DeleteBotDialog /> what goes with the bot", () => {
  it("counts its worker and its webhooks, and lists them", async () => {
    mountDialog(
      [BOT, WORKER],
      createRulesServer([
        webhookRule("rule-1", "Alerts"),
        webhookRule("rule-2", "Deploys"),
      ]),
      () => undefined,
    );
    expect(
      await screen.findByText(
        "It is deleted for good, with its 1 worker and 2 webhooks. This can't be undone.",
      ),
    ).not.toBeNull();
    expect(
      within(screen.getByTestId("bot-rules-list"))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Alerts", "Deploys"]);
  });

  it("lists and counts a name that has no rule", async () => {
    mountDialog(
      [BOT],
      createRulesServer([
        webhookRule("rule-1", "Alerts"),
        nameOnly("releasebot"),
      ]),
      () => undefined,
    );
    expect(
      await screen.findByText(
        "It is deleted for good, with its 2 triggers. This can't be undone.",
      ),
    ).not.toBeNull();
    expect(
      within(screen.getByTestId("bot-rules-list"))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Alerts", "releasebot"]);
  });

  it("says a bot's name in Jira goes with it, and is no trigger", async () => {
    mountDialog(
      [BOT],
      createRulesServer(ownJiraApp("@Reviewer", [])),
      () => undefined,
    );
    expect(
      await screen.findByText(
        "It is deleted for good, with its Jira name. This can't be undone.",
      ),
    ).not.toBeNull();
  });

  it.each([
    {
      chats: [BOT, WORKER],
      sentence: "It is deleted for good, with its 1 worker.",
    },
    {
      chats: [BOT],
      sentence: "It is deleted for good. It has no threads or workers.",
    },
  ])(
    "keeps today's sentence with nothing in use: $sentence",
    async ({ chats, sentence }) => {
      mountDialog(chats, createRulesServer([]), () => undefined);
      await waitFor(() => expect(confirmButton().disabled).toBe(false));
      expect(
        screen.getByText(`${sentence} This can't be undone.`),
      ).not.toBeNull();
      expect(screen.queryByTestId("bot-rules-list")).toBeNull();
    },
  );

  it("removes nothing itself", async () => {
    const server = createRulesServer([webhookRule("rule-1", "Alerts")]);
    const onDeleted = vi.fn<() => void>();
    mountDialog([BOT], server, onDeleted);
    await screen.findByTestId("bot-rules-list");
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(server.removals()).toEqual([]);
  });

  it("says the triggers are deleted too when the list can't be read", async () => {
    const server = createRulesServer([webhookRule("rule-1", "Alerts")]);
    server.inUseFailure = { kind: "unavailable" };
    const onDeleted = vi.fn<() => void>();
    mountDialog([BOT], server, onDeleted);
    expect(
      await screen.findByText("Its triggers are deleted too."),
    ).not.toBeNull();
    expect(screen.queryByTestId("bot-rules-list")).toBeNull();
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(server.removals()).toEqual([]);
  });
});

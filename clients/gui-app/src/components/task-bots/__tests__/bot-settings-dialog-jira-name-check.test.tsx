import { setupUser } from "./bot-settings-dialog-channel-mocks";
import {
  OWNER_ID,
  dialogState,
  MENTIONED_JIRA,
  openDialogAtTab,
  writesSettled,
} from "./bot-settings-dialog-channels-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  ENABLED_SLACK,
  UNCONNECTED_GITHUB,
  chatMention,
  createServer,
  opsOf,
  isChecked,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";

describe("a press waiting for a Jira name check", () => {
  async function editJira() {
    const gate = Promise.withResolvers<void>();
    onTestFinished(() => gate.resolve());
    const server = createServer({
      channels: [ENABLED_SLACK],
      descriptors: [
        MENTIONED_JIRA,
        {
          ...UNCONNECTED_GITHUB,
          installs: [{ installKey: "GH1", accountDisplayName: "Acme" }],
        },
      ],
      mentions: [
        {
          provider: "jira",
          state: "everywhere",
          scopes: [],
          names: [
            {
              installKey: "L1",
              scopeKey: null,
              mentionName: "Reviewer",
              workspaceKey: "a".repeat(64),
              workspaceLabel: "Acme",
              followsDisplayName: false,
            },
          ],
        },
        { provider: "github", state: "everywhere", scopes: [] },
      ],
      chatMentions: [chatMention("teams")],
      nameCheckGate: gate.promise,
    });
    const user = setupUser();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(await dialog.findByRole("button", { name: "Jira" }));
    const jira = within(await screen.findByRole("dialog", { name: "Jira" }));
    await user.click(jira.getByRole("button", { name: "Edit mention name" }));
    const field = await jira.findByRole("textbox", { name: "Mention name" });
    await user.clear(field);
    await user.paste("Night Watch");
    const checked = () =>
      waitFor(() =>
        expect(opsOf(server, "mention-name.check")).toHaveLength(1),
      );
    const answer = async () => {
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });
      await writesSettled();
    };
    const retire = async (
      outcome: "retry" | "unread" | "both unread" | "profile",
      read: "mentions" | "descriptors",
    ) => {
      await checked();
      const { mentions, descriptors } = server.state;
      if (read === "descriptors") {
        server.state.descriptors = descriptors.filter(
          ({ provider }) => provider !== "jira",
        );
        server.state.descriptorsFailed = ["jira"];
      } else {
        server.state.mentions = mentions.filter(
          ({ provider }) => provider !== "jira",
        );
        server.state.mentionsFailed = ["jira"];
        if (outcome === "both unread") {
          server.state.mentionsFailed.push("teams");
          server.state.chatMentions = [];
        }
      }
      await act(() =>
        dialogState.queryClient.invalidateQueries({
          queryKey: ["bot-connector-settings", read],
        }),
      );
      if (outcome !== "profile") await screen.findByText("Couldn't load Jira.");
      await screen.findByText("Couldn't save Mention name.");
      expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull();
      if (outcome === "retry") {
        server.state.mentions = mentions;
        server.state.mentionsFailed = [];
        server.state.descriptors = descriptors;
        server.state.descriptorsFailed = [];
        await user.click(dialog.getByRole("button", { name: "Retry" }));
        await dialog.findByRole("switch", { name: "Jira" });
      }
    };
    return { user, server, dialog, checked, answer, retire };
  }

  describe.each(["mentions", "descriptors"] as const)(
    "after a failed %s read",
    (read) => {
      it.each([
        { close: "X", retry: false },
        { close: "Escape", retry: false },
        { close: "X", retry: true },
        { close: "Escape", retry: true },
      ])(
        "sends Teams before the check answers when closed by $close (retry $retry)",
        async ({ close, retry }) => {
          const { user, server, dialog, retire, answer } = await editJira();
          await user.click(dialog.getByRole("switch", { name: "Teams" }));
          await retire(retry ? "retry" : "unread", read);
          if (close === "X")
            await user.click(dialog.getByRole("button", { name: "Close" }));
          else await user.keyboard("{Escape}");
          await waitFor(() =>
            expect(useBotSettingsDialogStore.getState().target).toBeNull(),
          );
          expect(opsOf(server, "mentions.update")).toMatchObject([
            { write: { provider: "teams", scopeKeys: [] } },
          ]);
          await answer();
          expect(opsOf(server, "mentions.update")).toHaveLength(1);
          expect(opsOf(server, "mention-name.update")).toEqual([]);
        },
      );
    },
  );

  it.each([
    { retry: false, refused: false },
    { retry: true, refused: false },
    { retry: true, refused: true },
  ])(
    "sends the held Teams switch once after Jira fails (retry $retry, late refusal $refused)",
    async ({ retry, refused }) => {
      const { user, server, dialog, retire, answer } = await editJira();
      if (refused)
        server.state.mentionNameCheckFailureByInstall.L1 = {
          kind: "mention_taken",
        };
      await user.click(dialog.getByRole("switch", { name: "Teams" }));
      await retire(retry ? "retry" : "unread", "mentions");
      await answer();
      await waitFor(() =>
        expect(opsOf(server, "mentions.update")).toMatchObject([
          { write: { provider: "teams", scopeKeys: [] } },
        ]),
      );
      await writesSettled();
      expect(opsOf(server, "mention-name.update")).toEqual([]);
      expect(isChecked(dialog.getByRole("switch", { name: "Teams" }))).toBe(
        false,
      );
    },
  );

  it("opens the requested Slack panel after Jira is retired", async () => {
    const { user, server, dialog, retire, answer } = await editJira();
    await user.click(dialog.getByRole("button", { name: "Slack" }));
    await retire("unread", "mentions");
    await screen.findByRole("dialog", { name: "Slack" });
    await answer();
    expect(screen.getByRole("dialog", { name: "Slack" })).toBeTruthy();
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });

  it("opens Profile as soon as Jira is retired and shows the unsaved name there", async () => {
    const { user, server, dialog, retire, answer } = await editJira();
    await user.click(dialog.getByRole("tab", { name: "Profile" }));
    await retire("profile", "mentions");
    await dialog.findByRole("textbox", { name: "Name" });
    await answer();
    expect(dialog.getByRole("textbox", { name: "Name" })).toBeTruthy();
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });

  it("rechecks Teams before releasing the switch held by Jira", async () => {
    const { user, server, dialog, retire, answer } = await editJira();
    await user.click(dialog.getByRole("switch", { name: "Teams" }));
    await retire("both unread", "mentions");
    await answer();
    await screen.findByText("Couldn't load Teams.");
    expect(opsOf(server, "mentions.update")).toEqual([]);
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });

  it("keeps Jira closed after Retry when the old check refuses its name", async () => {
    const { user, server, retire, answer } = await editJira();
    server.state.mentionNameCheckFailureByInstall.L1 = {
      kind: "mention_taken",
    };
    await user.click(screen.getByRole("button", { name: "Close Jira" }));
    await retire("retry", "mentions");
    await answer();
    expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull();
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });

  it("leaves the switch and panel alone when Jira refuses the live name", async () => {
    const { user, server, dialog, checked, answer } = await editJira();
    server.state.mentionNameCheckFailureByInstall.L1 = {
      kind: "mention_taken",
    };
    await user.click(dialog.getByRole("switch", { name: "Teams" }));
    await checked();
    await answer();
    await screen.findByText("Taken in Jira · Traycer");
    expect(isChecked(dialog.getByRole("switch", { name: "Teams" }))).toBe(true);
    expect(opsOf(server, "mentions.update")).toEqual([]);
  });
});

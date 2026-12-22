import { describe, expect, it } from "vitest";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
  type MoveInputs,
} from "../task-move-overview";
import { INPUTS } from "./task-move-fixtures";

describe("task move review model", () => {
  it("shows names only in access loss copy", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      names: new Map([["user-priya", "priya@contoso.com"]]),
    };
    const model = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES);
    expect(model.access.lossLine).not.toContain("priya@contoso.com");
    expect(model.access.lossLine).toContain("someone you invited");
  });

  it.each([
    [
      "offline physical computer",
      {
        hostId: "mac",
        label: "MacBook",
        sandbox: false,
        off: true,
        sandboxState: null,
      },
    ],
    [
      "suspended sandbox",
      {
        hostId: "sandbox",
        label: "Build sandbox",
        sandbox: true,
        off: false,
        sandboxState: "suspended",
      },
    ],
  ] as const)("keeps an %s selectable without waking it", (_label, target) => {
    const model = buildMoveOverview(
      { ...INPUTS, targets: [{ ...target, providerIds: null }] },
      { ...INITIAL_MOVE_CHOICES, offline: { "c-pool": "sync" } },
    );
    expect(model.targetOptions[0]).toMatchObject({
      hostId: target.hostId,
      asleepOrOff: true,
    });
    expect(model.computerSub).toBe("Moving won’t wake it.");
    expect(model.plan).not.toBeNull();
  });

  it("warns about local Git changes and hides the warning when the source is clean", () => {
    expect(
      buildMoveOverview(INPUTS, INITIAL_MOVE_CHOICES).localGit
        ?.dirtyWorkspaces[0],
    ).toMatchObject({
      uncommittedFiles: 4,
      unpushedCommits: 3,
    });
    const clean: MoveInputs = {
      ...INPUTS,
      sources: INPUTS.sources
        .filter((source) => source.state === "ok")
        .map((source) => ({
          ...source,
          facts: {
            ...source.facts,
            folders: source.facts.folders.map((folder) => ({
              ...folder,
              uncommittedFiles: 0,
              unpushedCommits: 0,
            })),
          },
        })),
    };
    expect(buildMoveOverview(clean, INITIAL_MOVE_CHOICES).localGit).toBeNull();
  });

  it("keeps the last-synced-copy choice disabled when the preview says there is no synced copy", () => {
    const preview = INPUTS.preview;
    if (preview === null) throw new Error("expected a preview");
    const model = buildMoveOverview(
      {
        ...INPUTS,
        preview: {
          ...preview,
          blockingChats: [{ chatId: "c-pool", reason: "no-synced-copy" }],
        },
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(model.bots.offlineChoices[0]?.chatId).toBe("c-pool");
    expect(model.bots.offlineChoices[0]?.syncDisabledReason).toMatch(
      /synced copy/i,
    );
    expect(model.draftPlan?.cloudCopyChatIds).toContain("c-pool");
  });

  it("discloses private children under shared bots and explains what a freeze stops", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: INPUTS.chats.map((chat) =>
        chat.chatId === "c-scratch"
          ? { ...chat, isPrivate: true, parentChatId: "c-api" }
          : chat,
      ),
      activeTurnChatIds: new Set(["c-api"]),
      runningShellChatIds: new Set(["c-notes"]),
    };
    const model = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES);
    expect(model.privateSection?.privateUnderSharedWarning).toContain(
      "private sub-bot",
    );
    expect(model.bots.freezeStopNote).toBe(
      "Active turns and running shells stop when the move starts.",
    );
  });

  it("only includes shared chats in the start plan", () => {
    const model = buildMoveOverview(INPUTS, {
      ...INITIAL_MOVE_CHOICES,
      offline: { "c-pool": "sync" },
    });
    expect(model.plan?.cloudCopyChatIds).not.toContain("c-scratch");
    expect(model.plan?.to).toEqual({ kind: "team", environmentId: "env-acme" });
    expect(
      model.setupSnapshot.movingBots.some((bot) => bot.chatId === "c-scratch"),
    ).toBe(false);
    expect(
      model.setupSnapshot.movingBots.some((bot) => bot.chatId === "c-api"),
    ).toBe(true);
    expect(model.bots.countLine).toContain("bots");
  });

  it("shows source check failure as a Local Git warning", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      sources: INPUTS.sources.map((source) =>
        source.state === "ok"
          ? {
              ...source,
              facts: {
                ...source.facts,
                folders: source.facts.folders.map((folder) => ({
                  ...folder,
                  uncommittedFiles: 0,
                  unpushedCommits: 0,
                  checkFailed: true,
                })),
              },
            }
          : source,
      ),
    };
    expect(
      buildMoveOverview(inputs, INITIAL_MOVE_CHOICES).localGit?.uncheckedNames,
    ).toContain("checkout-api");
  });
});

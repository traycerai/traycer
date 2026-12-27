import {
  CALL,
  appendedTexts,
  cardActions,
  dialLive,
  publish,
  say,
  setUpCall,
  settle,
  tearDownCall,
  voiceReads,
} from "./call-controller-harness";
import {
  answer,
  bot,
  hear,
  raiseApproval,
  quiet,
  soon,
  toolCall,
} from "./call-controller-cards-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MORE_ON_SCREEN_LINE } from "@/lib/voice/spoken-reply";
import { chatFileEditApprovalStateSchema } from "@traycer/protocol/host/agent/gui/subscribe";

beforeEach(setUpCall);
afterEach(tearDownCall);

const LONG_PATH = `src/${"deep-folder/".repeat(30)}file.ts`;

const SIXTY = `make${" target".repeat(8)}`;

const LONG_PURPOSE = `Run ${"checks ".repeat(50)}now`;
/** What is said of {@link LONG_PURPOSE}: cut between words, and said to be. */
const CUT_PURPOSE = `Run ${"checks ".repeat(42).trim()}. ${MORE_ON_SCREEN_LINE}`;

async function raiseEdit(paths: ReadonlyArray<string>): Promise<void> {
  await dialLive(CALL);
  bot().pendingFileEditApprovals = [
    chatFileEditApprovalStateSchema.parse({
      approvalId: "edit-1",
      toolName: "Edit",
      description: "Update the config",
      paths,
      operation: "edit",
      input: null,
      requestedAt: 1,
    }),
  ];
  publish(bot());
  await settle();
}

describe("what is read of a command or an edit", () => {
  const onScreen = (description: string) => ({
    reading: `Permission needed: ${description}. The full command is on screen. Allow or deny?`,
    readBack: `Allow: ${description}. The full command is on screen. Is that right?`,
  });

  it.each([
    {
      name: "a short command after its description",
      raised: () => raiseApproval(toolCall("a", "Run the tests", "npm test")),
      reading:
        "Permission needed: Run the tests. The command is npm test. Allow or deny?",
      readBack: "Allow: Run the tests. The command is npm test. Is that right?",
    },
    {
      name: "a command that is its own description, once",
      raised: () => raiseApproval(toolCall("a", "git status", "git  status")),
      reading: "Permission needed: git status. Allow or deny?",
      readBack: "Allow: git status. Is that right?",
    },
    {
      name: "a command of 60 characters",
      raised: () => raiseApproval(toolCall("a", "Run the build", SIXTY)),
      reading: `Permission needed: Run the build. The command is ${SIXTY}. Allow or deny?`,
      readBack: `Allow: Run the build. The command is ${SIXTY}. Is that right?`,
    },
    {
      name: "a command of 61 characters",
      raised: () => raiseApproval(toolCall("a", "Run the build", `${SIXTY}s`)),
      ...onScreen("Run the build"),
    },
    {
      name: "a command with a flag",
      raised: () =>
        raiseApproval(toolCall("a", "Watch the tests", "npm test --watch")),
      ...onScreen("Watch the tests"),
    },
    {
      name: "a command with a path",
      raised: () =>
        raiseApproval(toolCall("a", "List the sources", "ls src/lib")),
      ...onScreen("List the sources"),
    },
    {
      name: "a command of two lines",
      raised: () =>
        raiseApproval(toolCall("a", "Clear both", "rm one\nrm two")),
      ...onScreen("Clear both"),
    },
    {
      name: "an edit of more files than are said",
      raised: () => raiseEdit(["a.ts", "b.ts", "c.ts", "d.ts"]),
      reading:
        "Permission needed: Edit a.ts, b.ts, c.ts and 1 more, on screen. Allow or deny?",
      readBack:
        "Allow: Edit a.ts, b.ts, c.ts and 1 more, on screen. Is that right?",
    },
    {
      name: "an edit whose second path has no room",
      raised: () => raiseEdit(["src/a.ts", LONG_PATH, "src/c.ts", "src/d.ts"]),
      reading:
        "Permission needed: Edit src/a.ts and 3 more, on screen. Allow or deny?",
      readBack: "Allow: Edit src/a.ts and 3 more, on screen. Is that right?",
    },
    {
      name: "one path past the room, whole",
      raised: () => raiseEdit([LONG_PATH]),
      reading: `Permission needed: Edit ${LONG_PATH}. Allow or deny?`,
      readBack: `Allow: Edit ${LONG_PATH}. Is that right?`,
    },
  ])("reads $name, out and back", async ({ raised, reading, readBack }) => {
    await raised();

    expect(await hear()).toBe(reading);
    await answer("allow it", { outcome: "decision", decision: "allow" });
    expect(await hear()).toBe(readBack);
    await say("yes");

    expect(cardActions(bot())).toMatchObject([
      { decision: { approved: true } },
    ]);
  });

  it("reads a command again when the voice leaves out a word of it", async () => {
    await raiseApproval(
      toolCall("a", "Send the branch", "git push upstream main now"),
    );
    await soon();
    const reading = appendedTexts().at(-1);

    await voiceReads(
      "Permission needed: Send the branch. The command is git push upstream now. Allow or deny?",
    );
    await quiet();

    expect(appendedTexts().slice(0, 2)).toEqual([reading, reading]);
  });

  it.each([
    {
      description: "git push --force origin main",
      command: "git push --force origin main",
      asks: "Run a command. The full command is on screen.",
    },
    {
      description: "git push --for\u2026",
      command: "git push --force origin main",
      asks: "Run a command. The full command is on screen.",
    },
    {
      description: "Push the branch: git push --force",
      command: "git push --force",
      asks: "Push the branch. The full command is on screen.",
    },
    {
      description: "Force push (git push --force origin main)",
      command: "git push --force origin main",
      asks: "Force push. The full command is on screen.",
    },
    {
      description: "Force push `git push --force origin main`",
      command: "git push --force origin main",
      asks: "Force push. The full command is on screen.",
    },
    {
      description: "Force push - git push --force origin main",
      command: "git push --force origin main",
      asks: "Force push. The full command is on screen.",
    },
    {
      description:
        "Push git push --force origin main, then git push --force origin main",
      command: "git push --force origin main",
      asks: "Push, then. The full command is on screen.",
    },
    {
      description: "Force push: git push --for\u2026",
      command: "git push --force origin main",
      asks: "Force push. The full command is on screen.",
    },
    {
      description: "Git push --force origin main",
      command: "git push --force origin main",
      asks: "Run a command. The full command is on screen.",
    },
    {
      description: "Git push --for\u2026",
      command: "git push --force origin main",
      asks: "Run a command. The full command is on screen.",
    },
    {
      description: "Force push (GIT push --force origin main)",
      command: "git push --force origin main",
      asks: "Force push. The full command is on screen.",
    },
    {
      description: "git push --force origin main - overwrite the branch",
      command: "git push --force origin main",
      asks: "overwrite the branch. The full command is on screen.",
    },
    {
      description: "(git push --force origin main)!",
      command: "git push --force origin main",
      asks: "Run a command. The full command is on screen.",
    },
    {
      description: "Claude wants to run rm -rf dist",
      command: "rm -rf dist",
      asks: "Claude wants to run. The full command is on screen.",
    },
    {
      description: "Show working tree status",
      command: "git status --short",
      asks: "Show working tree status. The full command is on screen.",
    },
    {
      description: "Run the tests: npm test",
      command: "npm test",
      asks: "Run the tests. The command is npm test.",
    },
    {
      description: "Check git status",
      command: "git status",
      asks: "Check git status. The command is git status.",
    },
    {
      description: "git status",
      command: "git status",
      asks: "git status.",
    },
    {
      description: LONG_PURPOSE,
      command: "npm test",
      asks: `${CUT_PURPOSE} The command is npm test.`,
    },
  ])(
    "reads $command described as $description, out and back",
    async ({ description, command, asks }) => {
      await raiseApproval(toolCall("a", description, command));

      expect(await hear()).toBe(`Permission needed: ${asks} Allow or deny?`);
      await answer("allow it", { outcome: "decision", decision: "allow" });
      expect(await hear()).toBe(`Allow: ${asks} Is that right?`);
      await say("yes");

      expect(cardActions(bot())).toMatchObject([
        { decision: { approved: true } },
      ]);
    },
  );

  it("cuts a long description of a tool call that has no command", async () => {
    await raiseApproval({
      ...toolCall("a", LONG_PURPOSE, "npm test"),
      toolName: "fetch",
      input: null,
    });

    expect(await hear()).toBe(
      `Permission needed: ${CUT_PURPOSE} Allow or deny?`,
    );
  });

  it("takes neither the reading nor the read-back that leaves out where the command is", async () => {
    await raiseApproval(toolCall("a", "Watch the tests", "npm test --watch"));
    await soon();
    const reading = appendedTexts().at(-1);

    await voiceReads("Permission needed: Watch the tests. Allow or deny?");
    await quiet();
    expect(appendedTexts().slice(0, 2)).toEqual([reading, reading]);
    await hear();

    await answer("allow it", { outcome: "decision", decision: "allow" });
    await soon();
    const readBack = appendedTexts().at(-1);
    await voiceReads("Allow: Watch the tests. Is that right?");
    await soon();
    await say("yes");

    expect(cardActions(bot())).toEqual([]);
    expect(appendedTexts().at(-1)).toBe(readBack);
  });

  it("reads an edit again when the voice leaves out how many files more it covers", async () => {
    await raiseEdit(["a.ts", "b.ts", "c.ts", "d.ts"]);
    await soon();
    const reading = appendedTexts().at(-1);

    await voiceReads(
      "Permission needed: Edit a.ts, b.ts, c.ts. Allow or deny?",
    );
    await quiet();

    expect(appendedTexts().slice(0, 2)).toEqual([reading, reading]);
  });
});

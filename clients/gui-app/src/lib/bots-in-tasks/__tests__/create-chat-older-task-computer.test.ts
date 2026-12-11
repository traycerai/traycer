import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const GUI_APP_SRC = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
const CLIENTS = path.join(GUI_APP_SRC, "..", "..");

/**
 * Every package that sends host requests for the app. The CLI is not among
 * them: its host enforces its own rules on what it starts.
 */
const ROOTS = [
  GUI_APP_SRC,
  path.join(CLIENTS, "shared"),
  path.join(CLIENTS, "desktop", "src"),
];

/**
 * A request that starts a chat: `epic.createChat` sent on a client or as a
 * host mutation, or the mutation of `epic.continueSubagent`.
 */
const CREATE_CHAT_REQUEST =
  /\.request\w*\(\s*"epic\.(?:createChat|continueSubagent)"|useHostMutation<[^>]*"epic\.createChat"|method: "epic\.continueSubagent"/g;

const PREFLIGHT_CALL = /\brefuseChatOnOlderComputer\(/g;

/** Each root's own source files: no test, no test folder, no installed package. */
const ROOT_SOURCES = ROOTS.map((root) => ({
  root,
  files: globSync(["**/*.ts", "**/*.tsx"], {
    cwd: root,
    exclude: [
      "**/node_modules",
      "**/__tests__",
      "**/*.test.ts",
      "**/*.test.tsx",
    ],
  }).map((file) => path.join(root, file)),
}));

const createChatCallers = ROOT_SOURCES.flatMap(({ files }) => files).flatMap(
  (file) => {
    const text = readFileSync(file, "utf8");
    const requests = text.match(CREATE_CHAT_REQUEST)?.length ?? 0;
    if (requests === 0) return [];
    return [
      {
        file: path.relative(CLIENTS, file),
        requests,
        preflights: text.match(PREFLIGHT_CALL)?.length ?? 0,
      },
    ];
  },
);

describe("every chat this app starts", () => {
  it("is found where it is sent, in every package that sends for the app: the create mutation, a subagent continued as a chat, and the task panel's bots and threads", () => {
    for (const { root, files } of ROOT_SOURCES)
      expect(files, root).not.toEqual([]);
    expect(createChatCallers.map(({ file }) => file).sort()).toEqual([
      path.join(
        "gui-app",
        "src",
        "hooks",
        "epic",
        "use-epic-chat-mutations.ts",
      ),
      path.join(
        "gui-app",
        "src",
        "hooks",
        "epic",
        "use-epic-continue-subagent-mutation.ts",
      ),
      path.join("gui-app", "src", "lib", "bots-in-tasks", "start-thread.ts"),
    ]);
  });

  it("is refused first on a computer that runs an older Traycer", () => {
    for (const caller of createChatCallers) {
      expect(caller, caller.file).toMatchObject({
        preflights: caller.requests,
      });
    }
  });
});

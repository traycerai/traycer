import { readdirSync, readFileSync, statSync } from "node:fs";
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

/** A request of `epic.createChat`: sent on a client, or a host mutation of it. */
const CREATE_CHAT_REQUEST =
  /\.request\w*\(\s*"epic\.createChat"|useHostMutation<[^>]*"epic\.createChat"/g;

const PREFLIGHT_CALL = /\brefuseChatOnOlderTaskComputer\(/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory())
      return entry === "__tests__" || entry === "node_modules"
        ? []
        : sourceFiles(full);
    return /\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry) ? [full] : [];
  });
}

const createChatCallers = ROOTS.flatMap((root) => sourceFiles(root)).flatMap(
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
  it("is found where it is sent, in every package that sends for the app: the create mutation and the task panel's bots and threads", () => {
    for (const root of ROOTS) expect(sourceFiles(root), root).not.toEqual([]);
    expect(createChatCallers.map(({ file }) => file).sort()).toEqual([
      path.join(
        "gui-app",
        "src",
        "hooks",
        "epic",
        "use-epic-chat-mutations.ts",
      ),
      path.join("gui-app", "src", "lib", "bots-in-tasks", "start-thread.ts"),
    ]);
  });

  it("is refused first on a task's own computer that runs an older Traycer", () => {
    for (const caller of createChatCallers) {
      expect(caller, caller.file).toMatchObject({
        preflights: caller.requests,
      });
    }
  });
});

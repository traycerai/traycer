import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);

/** A request of `epic.createChat`: sent on a client, or a host mutation of it. */
const CREATE_CHAT_REQUEST =
  /\.request\w*\(\s*"epic\.createChat"|useHostMutation<[^>]*"epic\.createChat"/g;

const PREFLIGHT_CALL = /\brefuseChatOnOlderTaskComputer\(/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory())
      return entry === "__tests__" ? [] : sourceFiles(full);
    return /\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry) ? [full] : [];
  });
}

const createChatCallers = sourceFiles(SRC_DIR).flatMap((file) => {
  const text = readFileSync(file, "utf8");
  const requests = text.match(CREATE_CHAT_REQUEST)?.length ?? 0;
  if (requests === 0) return [];
  return [
    {
      file: path.relative(SRC_DIR, file),
      requests,
      preflights: text.match(PREFLIGHT_CALL)?.length ?? 0,
    },
  ];
});

describe("every chat this app starts", () => {
  it("is found where it is sent: the create mutation and the task panel's bots and threads", () => {
    expect(createChatCallers.map(({ file }) => file).sort()).toEqual([
      path.join("hooks", "epic", "use-epic-chat-mutations.ts"),
      path.join("lib", "bots-in-tasks", "start-thread.ts"),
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

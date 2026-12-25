import "../../../../live/__tests__/browser-globals";
import { chatRunSettingsSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import { beforeEach, expect, it, vi } from "vitest";
import { fakeRemote, noFolders } from "../../__tests__/fake-remote";
import { prepareLaunch } from "../../launch";

const stored = vi.hoisted(() => new Map<string, string>());

vi.mock("expo-sqlite", () => ({}));
vi.mock("../../../chat/images", () => ({ chatPictureFile: () => null }));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItemSync: (key: string) => stored.get(key) ?? null,
    setItemSync: (key: string, value: string) => void stored.set(key, value),
    removeItemSync: (key: string) => void stored.delete(key),
    getAllKeysSync: () => [...stored.keys()],
  },
}));
vi.mock("expo-file-system", () => ({
  Paths: { document: "" },
  Directory: class {},
  File: class {},
}));
// Reads the hook's snapshot once, as a first render does.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useSyncExternalStore: <T>(_subscribe: unknown, read: () => T) => read(),
}));

const content = { type: "doc", content: [] };
const settings = chatRunSettingsSchema.parse({
  harnessId: "codex",
  model: "test-model",
  agentMode: "regular",
  reasoningEffort: null,
  permissionMode: "auto",
});
const row = {
  message: "Retry to check.",
  launch: prepareLaunch({
    remote: fakeRemote(7).remote,
    draftId: "draft-1",
    workspace: noFolders,
    ids: null,
    teamId: null,
    content,
    typed: content,
    settings,
    remembered: settings,
  }),
};

/** The module as a fresh run of the app loads it. */
function start() {
  vi.resetModules();
  return import("../held");
}

beforeEach(() => {
  stored.clear();
});

it("keeps a held launch across a restart, for its sender only", async () => {
  (await start()).holdLaunch(row);
  const { useHeldLaunch } = await start();
  expect(useHeldLaunch("draft-1", "user-1")).toEqual(row);
  expect(useHeldLaunch("draft-1", "user-2")).toBeNull();
  expect(useHeldLaunch("draft-1", null)).toBeNull();
  expect(useHeldLaunch("draft-2", "user-1")).toBeNull();
});

it("forgets a settled launch across a restart", async () => {
  const first = await start();
  first.holdLaunch(row);
  first.settleLaunch("draft-1");
  const { useHeldLaunch } = await start();
  expect(useHeldLaunch("draft-1", "user-1")).toBeNull();
});

it("drops a corrupt stored row and keeps the others", async () => {
  (await start()).holdLaunch(row);
  stored.set("lab.launch.broken", "{not json");
  const { useHeldLaunch } = await start();
  expect(useHeldLaunch("draft-1", "user-1")).toEqual(row);
  expect([...stored.keys()]).toEqual(["lab.launch.draft-1"]);
});

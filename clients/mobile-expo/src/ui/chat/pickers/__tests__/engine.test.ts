import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { queryClient } from "@/lib/query-client";
import { commitSelection } from "@/stores/composer/commit-selection";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import type { ComputerClient } from "../../../../client";
import type { Answer } from "../catalog";
import {
  createEngine,
  type Engine,
  type EngineInput,
  type RunChange,
} from "../engine";
import { samples } from "../sample";

vi.hoisted(() => {
  const kept = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const window = Object.assign(new EventTarget(), { localStorage });
  Object.assign(globalThis, { localStorage, window });
});

const codex: ChatRunSettings = {
  harnessId: "codex",
  model: "gpt-5.4-mini",
  permissionMode: "full_access",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
  ultracode: false,
};

let providers: Answer<"providers.list">;
let asked: string[];
let running: (() => void)[];
beforeEach(() => {
  providers = { providers: [], native: null };
  asked = [];
  running = [];
});
afterEach(() => {
  for (const stop of running) stop();
  queryClient.clear();
  localStorage.clear();
  useComposerRunSettingsStore.setState(
    useComposerRunSettingsStore.getInitialState(),
  );
  useComposerHarnessMemoryStore.setState(
    useComposerHarnessMemoryStore.getInitialState(),
  );
});

/** A computer that lists the sample agents and models. */
function computer(hostId: string): ComputerClient {
  const sendUnary = async (method: string, params: { harnessId?: string }) => {
    asked.push([method, params.harnessId].filter(Boolean).join(" "));
    if (method === "providers.list") return providers;
    if (method === "agent.gui.listHarnesses") return samples[method]({});
    if (method === "agent.gui.listModels")
      return samples[method]({
        harnessId: params.harnessId === "claude" ? "claude" : "codex",
        workingDirectory: null,
      });
    throw new Error(method);
  };
  return Object.assign(Object.create(null), {
    name: hostId,
    remote: {
      session: { sendUnary },
      streamClient: {
        subscribe: () => ({
          onServerFrame: () => undefined,
          onStatusChange: () => undefined,
          close: () => undefined,
        }),
      },
      hostId,
      userId: "person",
      signal: new AbortController().signal,
      unaryVersion: () => null,
    },
  });
}

function start(patch: Partial<EngineInput>): {
  engine: Engine;
  changes: RunChange[];
  input: EngineInput;
} {
  const changes: RunChange[] = [];
  const input: EngineInput = {
    computer: computer("host"),
    target: { kind: "chat", epicId: "task", chatId: "chat", line: null },
    settings: null,
    inherited: null,
    opencodeLine: null,
    settingsPending: false,
    accountChosen: false,
    active: true,
    onSettings: (change) => changes.push(change),
    ...patch,
  };
  const engine = createEngine(input);
  running.push(engine.start());
  return { engine, changes, input };
}

test("a chat runs with its own settings once its model is listed", async () => {
  const { engine, changes } = start({ settings: codex });
  await vi.waitFor(() =>
    expect(engine.run.store.getState().selectedModel?.slug).toBe(codex.model),
  );
  expect(engine.run.read()).toEqual(codex);
  expect(changes).toEqual([]);
});

test("nothing is read or sent while a chat's settings are on their way", async () => {
  const { engine, input } = start({ settingsPending: true });
  await vi.waitFor(() =>
    expect(engine.run.store.getState().catalog.harnesses).toBeDefined(),
  );
  expect(engine.run.read()).toBeNull();
  expect(
    asked.filter((read) => read.startsWith("agent.gui.listModels")),
  ).toEqual([]);

  engine.update({ ...input, settings: codex, settingsPending: false });
  await vi.waitFor(() => expect(engine.run.read()).toEqual(codex));
});

test("a change to another agent waits for its models, then is told once", async () => {
  const { engine, changes } = start({ settings: codex });
  await vi.waitFor(() => expect(engine.run.read()).not.toBeNull());

  commitSelection(engine.run.store, "claude", null, null);
  expect(engine.run.read()).toBeNull();
  await vi.waitFor(() => expect(changes).toHaveLength(1));
  expect(changes[0]?.settings).toMatchObject({
    harnessId: "claude",
    model: "sonnet-4.6",
    reasoningEffort: "medium",
  });
  expect(engine.run.read()).toEqual(changes[0]?.settings);
  expect(
    useComposerRunSettingsStore.getState().getEpicRunSettings("task", "host"),
  ).toMatchObject({ harnessId: "claude", model: "sonnet-4.6" });
});

test("a new chat starts from the task's last run, and keeps it", async () => {
  const last = useComposerRunSettingsStore.getState();
  last.setGlobalRunSettings("host", codex, 1);
  last.setEpicRunSettings(
    "task",
    "host",
    { ...codex, harnessId: "claude", model: "opus-4.6" },
    1,
  );
  const target = { kind: "new", epicId: "task", draftKey: "draft" } as const;
  const { engine, input } = start({ target });
  await vi.waitFor(() =>
    expect(engine.run.read()).toMatchObject({ model: "opus-4.6" }),
  );
  last.setEpicRunSettings("task", "host", codex, 2);
  engine.update({ ...input, accountChosen: true });
  expect(engine.run.read()).toMatchObject({ model: "opus-4.6" });
});

test("a model the computer does not list is shown as another, and kept", async () => {
  const gone = { ...codex, model: "retired" };
  const { engine, changes } = start({ settings: gone });
  await vi.waitFor(() =>
    expect(engine.run.read()).toMatchObject({ model: "gpt-5.4" }),
  );
  engine.run.store.getState().setReasoning("low");
  expect(engine.run.store.getState().values.selection.modelSlug).toBe(
    "retired",
  );
  expect(changes).toEqual([]);
});

test("a chat whose sandbox sleeps keeps a model this computer does not list", async () => {
  const elsewhere = { ...codex, model: "sandbox-only" };
  const { engine, input } = start({ settings: elsewhere, sandbox: "resting" });
  const { store } = engine.run;
  await vi.waitFor(() =>
    expect(store.getState().catalog.modelsLoaded).toBe(true),
  );
  expect(engine.run.read()).toEqual(elsewhere);

  engine.update({ ...input, sandbox: null });
  expect(engine.run.read()).toMatchObject({ model: "gpt-5.4" });
});

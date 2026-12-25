import type { JsonContent } from "@traycer/protocol/common/registry";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DRAFT_UPSERT_DEBOUNCE_MS } from "@/lib/drafts/draft-mirror-timing";
import type { PoolDraftSaveResult } from "@/lib/drafts/pool-drafts";
import { createAutosave } from "../autosave";

const text = (words: string): JsonContent => ({ type: "text", text: words });

function start() {
  const save = vi.fn<(content: JsonContent) => Promise<PoolDraftSaveResult>>();
  const port = {
    signIn: new AbortController().signal,
    save,
    refuse: vi.fn(),
    done: vi.fn(),
  };
  return { ...port, autosave: createAutosave(port) };
}

const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it("saves once more, with the latest text, after edits during a save", async () => {
  const { autosave, save } = start();
  let finish: () => void = () => undefined;
  save.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve("saved");
    }),
  );
  save.mockResolvedValue("saved");
  autosave.change(text("a"));
  await after(DRAFT_UPSERT_DEBOUNCE_MS);
  autosave.change(text("ab"));
  autosave.change(text("abc"));
  await after(DRAFT_UPSERT_DEBOUNCE_MS);
  expect(save).toHaveBeenCalledTimes(1);
  finish();
  await after(60_000);
  expect(save.mock.calls).toEqual([[text("a")], [text("abc")]]);
});

it("retries a failed save after longer and longer waits, then stops", async () => {
  const { autosave, save } = start();
  save.mockRejectedValue(new Error("offline"));
  autosave.change(text("a"));
  await after(DRAFT_UPSERT_DEBOUNCE_MS);
  let calls = 1;
  for (const wait of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]) {
    await after(wait - 1);
    expect(save).toHaveBeenCalledTimes(calls);
    await after(1);
    calls += 1;
    expect(save).toHaveBeenCalledTimes(calls);
  }
  await after(120_000);
  expect(save).toHaveBeenCalledTimes(calls);
});

it("stops saving after a refusal", async () => {
  const { autosave, save, refuse } = start();
  save.mockResolvedValue("gone");
  autosave.change(text("a"));
  await after(DRAFT_UPSERT_DEBOUNCE_MS);
  autosave.change(text("ab"));
  autosave.flush();
  await after(60_000);
  expect(save).toHaveBeenCalledTimes(1);
  expect(refuse).toHaveBeenCalledTimes(1);
});

it("saves what is left when closed, and is done after that save", async () => {
  const { autosave, save, done } = start();
  save.mockResolvedValue("saved");
  save.mockRejectedValueOnce(new Error("offline"));
  autosave.change(text("a"));
  autosave.close();
  expect(save.mock.calls).toEqual([[text("a")]]);
  await after(999);
  expect(done).not.toHaveBeenCalled();
  await after(1);
  expect(save).toHaveBeenCalledTimes(2);
  expect(done).toHaveBeenCalledTimes(1);
});

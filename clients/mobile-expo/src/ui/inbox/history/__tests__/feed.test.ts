import { DEFAULT_HISTORY_SEARCH } from "@/lib/history-search";
import { expect, it } from "vitest";
import type { ComputerClient } from "../../../../client";
import { sampleHistory } from "../sample";

const computer: ComputerClient = {
  account: null,
  pool: () => null,
  copies: () => null,
  name: "Sample",
  remote: null,
  tasks: () =>
    Promise.resolve([
      { id: "a", title: "Relay retries" },
      { id: "b", title: "Billing page" },
    ]),
  chats: () => Promise.resolve([]),
  open: () => {
    throw new Error("No chat is opened here.");
  },
  dispose: () => undefined,
};

it("shows a later search's narrowed rows before it reads again", async () => {
  const first = sampleHistory(computer, DEFAULT_HISTORY_SEARCH);
  expect(first.get().status).toBe("loading");
  await first.refresh();
  const second = sampleHistory(computer, {
    ...DEFAULT_HISTORY_SEARCH,
    query: "relay",
  }).get();
  expect(second.status).toBe("ready");
  expect(second.items.map((item) => item.id)).toEqual(["a"]);
});

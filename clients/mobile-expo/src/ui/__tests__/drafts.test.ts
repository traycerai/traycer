import { expect, it, vi } from "vitest";
import { Drafts } from "../drafts";

it("blocks a duplicate send after reopening and keeps the failed draft for retry", async () => {
  const drafts = new Drafts();
  const pending = Promise.withResolvers<void>();
  drafts.edit("chat", "Try again");
  const first = drafts.send("chat", {
    send: () => pending.promise,
    close: vi.fn(),
  });

  const reopened = { send: vi.fn(() => Promise.resolve()), close: vi.fn() };
  const snapshots = [drafts.read("chat")];
  const unsubscribe = drafts.subscribe(() =>
    snapshots.push(drafts.read("chat")),
  );
  await drafts.send("chat", reopened);
  expect(reopened.send).not.toHaveBeenCalled();

  pending.reject(new Error("Offline"));
  await first;
  await drafts.send("chat", reopened);
  unsubscribe();

  expect(reopened.send).toHaveBeenCalledWith("Try again");
  expect(snapshots).toEqual([
    { text: "Try again", sending: true, failed: false },
    { text: "Try again", sending: false, failed: true },
    { text: "Try again", sending: true, failed: false },
    { text: "", sending: false, failed: false },
  ]);
});

it("keeps another chat's snapshot stable through edits and a successful send", async () => {
  const drafts = new Drafts();
  drafts.edit("other", "Unfinished");
  const other = drafts.read("other");

  drafts.edit("chat", "Send this");
  const send = vi.fn(() => Promise.resolve());
  await drafts.send("chat", { send, close: vi.fn() });

  expect(send).toHaveBeenCalledWith("Send this");
  expect(drafts.read("other")).toBe(other);
  expect(other.text).toBe("Unfinished");
});

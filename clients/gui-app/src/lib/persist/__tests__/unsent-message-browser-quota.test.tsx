import { act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { persistKey, recordMapStorageKey, STORE_KEYS } from "../keys";
import {
  dispatchCaptured,
  identity,
} from "./mirrored-draft-delivery-test-support";
import { openTab } from "./unsent-browser-test-support";
import { controls, lose } from "./unsent-window-test-support";

it("keeps an unsaved message through a failed Edit until storage accepts it once", async () => {
  const a = await openTab(identity.userId);
  const { useUnsentMessageStore } =
    await import("@/stores/chats/unsent-message-store");
  const id = dispatchCaptured(a);
  const key = recordMapStorageKey(persistKey(STORE_KEYS.unsentMessages), id);
  const localWrite = localStorage.setItem.bind(localStorage);
  const sessionWrite = sessionStorage.setItem.bind(sessionStorage);
  let attempts = 0;
  const full = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, name, value) {
      if (this === localStorage && name === key && value !== "null") {
        attempts++;
        throw new DOMException("full", "QuotaExceededError");
      }
      if (this === sessionStorage) sessionWrite(name, value);
      else localWrite(name, value);
    });
  lose(a);
  const row = await controls(a, id);
  const original = row.read();
  expect(original?.restoreContent).toEqual(MESSAGE_CONTENT);
  expect(useUnsentMessageStore.getState().unsavedIds.has(id)).toBe(true);
  await act(() => Promise.resolve(row.press("edit")));
  expect(attempts).toBe(2);
  expect(row.read()).toBe(original);
  expect(useUnsentMessageStore.getState().unsavedIds.has(id)).toBe(true);
  expect(row.draft()).not.toEqual(MESSAGE_CONTENT);
  full.mockRestore();
  await act(() => Promise.resolve(row.press("edit")));
  expect(row.draft()).toEqual(MESSAGE_CONTENT);
  expect(row.read()).toBeNull();
  expect(localStorage.getItem(key)).toBe("null");
  expect(a.session.sent.filter((f) => f.kind === "send")).toHaveLength(1);
});

import { beforeEach, expect, it, vi } from "vitest";
import { SecureStoragePlugin } from "../runner/plugins/secure-storage";

const items = vi.hoisted(() => new Map<string, string>());
vi.mock("expo-secure-store", async () =>
  (await import("./keychain")).secureStore(items),
);

beforeEach(() => items.clear());

it("lists both of two keys set at once", async () => {
  await Promise.all([
    SecureStoragePlugin.set({ key: "first", value: "1" }),
    SecureStoragePlugin.set({ key: "second", value: "2" }),
  ]);
  expect(await SecureStoragePlugin.keys()).toEqual({
    value: ["first", "second"],
  });
});

it("forgets a removed key", async () => {
  await SecureStoragePlugin.set({ key: "first", value: "1" });
  await SecureStoragePlugin.remove({ key: "first" });
  expect(await SecureStoragePlugin.keys()).toEqual({ value: [] });
  await expect(SecureStoragePlugin.get({ key: "first" })).rejects.toThrow();
});

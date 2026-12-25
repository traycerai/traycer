import { expect, it, vi } from "vitest";
import type { ThemeDefinition } from "@/lib/themes/theme-definition";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { asCopies, install } from "../theme/staging";

// File access and the file picker are native modules.
vi.mock("expo-file-system", () => ({}));
vi.mock("expo-document-picker", () => ({}));

function theme(id: string, pack: string | null): ThemeDefinition {
  return {
    version: 1,
    id,
    name: id,
    appearance: "dark",
    base: "neutral",
    colors: {},
    syntax: null,
    ...(pack === null ? {} : { collection: { id: pack, name: pack } }),
  };
}

it("copies under new ids, keeping each pack together", () => {
  let next = 0;
  const copies = asCopies(
    [theme("a", "one"), theme("b", "one"), theme("c", "two"), theme("d", null)],
    () => `new-${next++}`,
  );
  const ids = copies.map((copy) => copy.id);
  expect(new Set(ids).size).toBe(4);
  expect(ids).not.toContain("a");
  const [first, second, third, fourth] = copies.map(
    (copy) => copy.collection?.id,
  );
  expect(first).toBe(second);
  expect(first).not.toBe("one");
  expect(third).not.toBe(first);
  expect(fourth).toBeUndefined();
});

it("installs nothing when the saved themes changed since the review", async () => {
  const installThemes = vi.fn(async () => true);
  useThemeLibraryStore.setState({
    themes: [theme("a", null)],
    installThemes,
  });
  await expect(
    install(
      { themes: [theme("a", null)], replaceCollectionIds: [], baseline: "[]" },
      false,
    ),
  ).resolves.toContain("changed while you were reviewing");
  expect(installThemes).not.toHaveBeenCalled();
});

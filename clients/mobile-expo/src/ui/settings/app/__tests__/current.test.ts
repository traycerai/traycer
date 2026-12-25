import { expect, it, vi } from "vitest";
import type { ThemeDefinition } from "@/lib/themes/theme-definition";
import { pickedTheme } from "../theme/current";

// The keychain is a native module.
vi.mock("expo-secure-store", () => ({ getItem: () => null }));

const own: ThemeDefinition = {
  version: 1,
  id: "mine",
  name: "Mine",
  appearance: "dark",
  base: "nord",
  colors: {},
  syntax: null,
};

function picked(id: string | null, appearance: "light" | "dark") {
  return pickedTheme(
    { themes: [own], selected: { light: id, dark: id } },
    appearance,
  );
}

it("picks the person's own theme in its appearance", () => {
  expect(picked("mine", "dark")).toEqual({
    id: "mine",
    name: "Mine",
    preset: "nord",
    saved: own,
  });
});

it("picks a built-in theme", () => {
  expect(picked("dracula", "light")).toMatchObject({
    id: "dracula",
    preset: "dracula",
    saved: null,
  });
});

it("falls back to Neutral for an id it cannot draw", () => {
  const neutral = { id: "neutral", preset: "neutral", saved: null };
  expect(picked("deleted", "dark")).toMatchObject(neutral);
  expect(picked("mine", "light")).toMatchObject(neutral);
});

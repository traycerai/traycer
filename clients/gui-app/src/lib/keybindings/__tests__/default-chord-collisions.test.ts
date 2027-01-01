/**
 * Cross-action guard, on both platforms: no two chord-kind actions resolve to
 * the same default chord.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPlatformMock } from "@/__tests__/create-platform-mock";

const platformMock = vi.hoisted(() => ({ mac: false }));
vi.mock("@/lib/keybindings/platform", () => createPlatformMock(platformMock));

import {
  ACTION_IDS,
  ACTION_META,
  resolveActionDefaultChord,
} from "@/lib/keybindings/actions";
import { setWebApp } from "@/lib/mobile-app";
import { browserKeepsChord } from "@/lib/keybindings/shortcut-hints";

describe.each([
  { isMac: true, web: false, label: "mac" },
  { isMac: false, web: false, label: "non-mac" },
  { isMac: true, web: true, label: "mac, website" },
  { isMac: false, web: true, label: "non-mac, website" },
])("chord-kind action defaults on $label", ({ isMac, web }) => {
  afterEach(() => {
    setWebApp(false);
  });

  it("has no duplicate resolved default across actions, and on the website none the browser keeps", () => {
    platformMock.mac = isMac;
    setWebApp(web);
    const holders = new Map<string, string>();
    for (const id of ACTION_IDS) {
      const meta = ACTION_META[id];
      if (meta.kind !== "chord") continue;
      const chord = resolveActionDefaultChord(meta);
      if (chord === null) continue;
      const holder = holders.get(chord);
      expect(
        holder,
        `${id} and ${holder ?? ""} both default to "${chord}"`,
      ).toBeUndefined();
      holders.set(chord, id);
      if (web) expect(browserKeepsChord(chord), `${id}: ${chord}`).toBe(false);
    }
  });
});

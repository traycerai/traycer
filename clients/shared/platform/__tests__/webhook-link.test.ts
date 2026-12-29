import { describe, expect, it } from "vitest";
import { WebhookLinkPresses, type TakenPressStorage } from "../webhook-link";

function memoryStorage(): TakenPressStorage {
  let text: string | null = null;
  return {
    read: () => text,
    write: (next) => {
      text = next;
    },
  };
}

function pressed(press: string) {
  return { press, environmentId: null };
}

describe("WebhookLinkPresses", () => {
  it("does not open a taken press again, now or from the same storage later", () => {
    const storage = memoryStorage();
    const presses = new WebhookLinkPresses(storage);

    presses.take(pressed("one"));

    expect(presses.opens(pressed("one"), true)).toBe(false);
    expect(new WebhookLinkPresses(storage).opens(pressed("one"), true)).toBe(
      false,
    );
  });

  it("opens a press not taken yet, live or not", () => {
    const presses = new WebhookLinkPresses(memoryStorage());
    presses.take(pressed("one"));

    expect(presses.opens(pressed("two"), true)).toBe(true);
    expect(presses.opens(pressed("two"), false)).toBe(true);
  });

  it("opens a link that names no press only when it is live", () => {
    const presses = new WebhookLinkPresses(memoryStorage());
    const bare = { press: null, environmentId: null };
    presses.take(bare);

    expect(presses.opens(bare, true)).toBe(true);
    expect(presses.opens(bare, false)).toBe(false);
  });

  it("keeps the newest presses and drops the oldest", () => {
    const storage = memoryStorage();
    const presses = new WebhookLinkPresses(storage);
    for (let index = 0; index < 65; index += 1)
      presses.take(pressed(`press-${index}`));

    const later = new WebhookLinkPresses(storage);

    expect(later.opens(pressed("press-64"), true)).toBe(false);
    expect(later.opens(pressed("press-1"), true)).toBe(false);
    expect(later.opens(pressed("press-0"), true)).toBe(true);
  });
});

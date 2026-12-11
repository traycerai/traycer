import type { Locator } from "@playwright/test";

/**
 * Waits until every animation and transition on `target` and below it has
 * finished, so what is measured next is where the surface rests. A dialog
 * zooms in from 95% over 100ms, and a box read mid-zoom is scaled.
 * `getAnimations({ subtree: true })` covers a CSS animation and a transition
 * alike; a cancelled one rejects `finished`, so each is settled, not awaited.
 * With motion off there is none and this returns at once.
 */
export async function settled(target: Locator): Promise<void> {
  await target.evaluate(async (node) => {
    await Promise.allSettled(
      node
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished),
    );
  });
}

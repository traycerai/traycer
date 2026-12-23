/**
 * A page with no held edits, opened and then served by another server. There
 * is nothing to ask a server about, so nothing waits for an answer, and the
 * page never says that its writer is lost.
 */
import { expect, it, onTestFinished } from "vitest";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import {
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/** How long the opening of a page waits for an answer about held edits. */
const OPENING_WAIT_MS = 5_000;

it("opens a page with nothing held without waiting, and never shows its writer as lost", async () => {
  onTestFinished(prepareHeldBodyReleaseWorld());
  const waits = captureTimeouts([OPENING_WAIT_MS], "open-epic/store.ts");
  onTestFinished(waits.restore);
  let waited = false;
  void waits.firstCaptured.then(() => {
    waited = true;
  });

  const name = "nothing-held";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    minors: { pool: 7, computer: 7 },
    staysOnComputer: true,
  });
  const registry = __getOpenEpicRegistryForTests();
  const shownWriters: string[] = [];
  const watched = new Set<OpenEpicStoreHandle>();
  const watch = () => {
    const shown = registry.peek(`epic-${name}`);
    if (shown === null) return;
    const writer =
      shown.store.getState().displayedWriterByArtifactId[rig.artifactId];
    if (writer !== undefined) shownWriters.push(writer);
    if (watched.has(shown)) return;
    watched.add(shown);
    onTestFinished(shown.store.subscribe(watch));
  };
  watch();
  onTestFinished(registry.subscribe(watch));

  await rig.restartComputer({ paragraphs: ["published words"], position: 72 });
  await rig.reaches({ text: ["published words"], order: "exact" });

  expect(waited).toBe(false);
  expect(watched.size).toBe(2);
  expect(new Set(shownWriters)).toEqual(new Set(["writable"]));
});

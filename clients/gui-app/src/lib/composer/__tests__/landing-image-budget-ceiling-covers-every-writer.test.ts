/**
 * `LANDING_IMAGE_MAX_BYTES_PER_IMAGE` is a claim about EVERY path that can put
 * bytes in the landing partition, and this is where that claim is checked.
 *
 * ## Why this file exists
 *
 * Admission tests read the ceiling back, so their boundary moves with it.
 *
 * Overflow at 13 images gives only a lower bound.
 *
 * ## What the constant has to be
 *
 * On cold start rootByteCost uses the per-image ceiling when neither a measured
 * nor a positive declared size is available. Undercharging risks exceeding the
 * budget. See WRITERS for the bounds. Legacy animations can exceed the paste
 * limit because re-encoding can lose frames.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  LANDING_IMAGE_MAX_BYTES_PER_IMAGE,
  LEGACY_STASH_IMAGE_MAX_BYTES,
} from "@/lib/composer/landing-image-budget";
import { PREPARED_IMAGE_POLICY } from "@/lib/composer/composer-image-preparation-session";

const GUI_APP_ROOT = join(import.meta.dirname, "..", "..", "..", "..");

function readSource(relativePath: string): string {
  return readFileSync(join(GUI_APP_ROOT, relativePath), "utf8");
}

/** Production `.ts`/`.tsx` under `src`, tests and their directories excluded. */
function productionSources(): string[] {
  const found: string[] = [];
  const walk = (relativeDir: string): void => {
    for (const entry of readdirSync(join(GUI_APP_ROOT, relativeDir), {
      withFileTypes: true,
    })) {
      const relativePath = `${relativeDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name === "__tests__" || entry.name === "node_modules") {
          continue;
        }
        walk(relativePath);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name)) continue;
      if (/\.(test|spec)\.tsx?$/.test(entry.name)) continue;
      found.push(relativePath);
    }
  };
  walk("src");
  return found;
}

/**
 * Scan column-zero named imports of startImageWrite and startImageWrites.
 * A bare put call is ambiguous, and indented comment examples should not
 * count. This assumes the repository's usual import and comment style.
 * Writers must import the binding directly for this scan to find them.
 *
 * ## Why `startImageRestore` callers are not in this population
 *
 * Restores verify the bytes against the image hash named by the document.
 * This reproduces an existing image, like a cross-partition move.
 * Their looser fetch caps (16 MiB for cloud recovery) do not bound new
 * images. Add any new source of larger blobs to WRITERS.
 */
function actualImageWriters(): string[] {
  const importsStartImageWrite =
    /^import\s*\{[^}]*\bstartImageWrites?\b[^}]*\}\s*from\s*["'][^"']*landing-image-store["']/m;
  return productionSources().filter((relativePath) => {
    if (relativePath === "src/lib/composer/landing-image-store.ts")
      return false;
    return importsStartImageWrite.test(readSource(relativePath));
  });
}

/**
 * Every module that begins an image write, with the ceiling that bounds what it can
 * write. Keyed by path so the enumeration below can prove the list is complete
 * rather than merely plausible.
 */
const WRITERS = [
  {
    path: "src/hooks/composer/use-composer-paste.ts",
    bound: PREPARED_IMAGE_POLICY.byteCeiling,
    why: "prepares under PREPARED_IMAGE_POLICY",
  },
  {
    path: "src/hooks/composer/use-landing-composer-paste.ts",
    bound: PREPARED_IMAGE_POLICY.byteCeiling,
    why: "prepares under PREPARED_IMAGE_POLICY",
  },
  {
    path: "src/hooks/composer/use-composer-pending-image-ingest.ts",
    bound: PREPARED_IMAGE_POLICY.byteCeiling,
    why: "prepares under PREPARED_IMAGE_POLICY",
  },
  {
    path: "src/lib/browser-view/annotation/browser-annotation-attach.ts",
    bound: PREPARED_IMAGE_POLICY.byteCeiling,
    why: "prepares the crop under PREPARED_IMAGE_POLICY",
  },
  {
    path: "src/components/canvas-artifact/canvas-annotation-attach.ts",
    bound: PREPARED_IMAGE_POLICY.byteCeiling,
    why: "prepares the canvas selection crop under PREPARED_IMAGE_POLICY, like the browser-annotation crop",
  },
  {
    path: "src/lib/composer/landing-image-import.ts",
    bound: LEGACY_STASH_IMAGE_MAX_BYTES,
    // Two callers, neither of which applies a size ceiling, so the bound is a
    // fact about the bytes each can present rather than about a check:
    // `stash-migration.ts` replays stash blobs (animations kept at full size by
    // the stash's own policy), and `unrecorded-prompt-handoff.ts` replays
    // inline b64 nodes through `materializeInlineImages`, which gates on MIME
    // only. Naming just the stash caller here read as if the other did not
    // exist.
    why: "writes verbatim for two callers - legacy stash blobs and replayed inline handoff nodes - neither of which applies a size ceiling",
  },
  {
    path: "src/lib/composer/landing-image-move.ts",
    bound: PREPARED_IMAGE_POLICY.byteCeiling,
    why: "re-writes bytes another writer already admitted",
  },
] as const;

describe("the landing per-image ceiling bounds every writer", () => {
  it("is at least as large as each writer's own ceiling", () => {
    for (const writer of WRITERS) {
      expect(
        LANDING_IMAGE_MAX_BYTES_PER_IMAGE,
        `${writer.path} (${writer.why})`,
      ).toBeGreaterThanOrEqual(writer.bound);
    }
  });

  it("is EXACTLY the largest of them - a ceiling above every writer is also a tax", () => {
    // Not just `>=`. Charging more than any writer can land over-charges every
    // unmeasured root on a cold start, which refuses pastes that would fit -
    // the failure this constant had in the opposite direction, and just as
    // invisible, since it only shows up before the startup measurement lands.
    const largest = Math.max(...WRITERS.map((writer) => writer.bound));
    expect(LANDING_IMAGE_MAX_BYTES_PER_IMAGE).toBe(largest);
  });

  it("the two bounds really do disagree, so the max above is doing work", () => {
    // If the bounds converge, substituting the paste limit becomes invisible.
    // Migration still writes legacy stash blobs verbatim.
    expect(LEGACY_STASH_IMAGE_MAX_BYTES).not.toBe(
      PREPARED_IMAGE_POLICY.byteCeiling,
    );
  });

  it("names every image writer, so a new writer cannot be added silently", () => {
    // Types impose no byte bound. Compare both ways to catch new writers.
    const store = readSource("src/lib/composer/landing-image-store.ts");
    expect(store).toContain("export function startImageWrite(");

    const declared = [...new Set(WRITERS.map((writer) => writer.path))].sort();
    expect(declared.length).toBe(WRITERS.length);
    expect(actualImageWriters().sort()).toEqual(declared);
  });

  it("the enumeration discriminates - it is not matching every file it reads", () => {
    // Recovery imports from the same store and writes bytes, so matching
    // just the module path or a binding prefix would wrongly include it.
    const recovery = "src/lib/drafts/cloud-draft-image-recovery.ts";
    expect(readSource(recovery)).toContain("startImageRestore");
    expect(actualImageWriters()).not.toContain(recovery);

    // And the walk really did read the tree, rather than returning an empty set
    // that would make the comparison above vacuous.
    expect(productionSources().length).toBeGreaterThan(500);
    expect(productionSources()).toContain(recovery);
  });
});

/**
 * `LANDING_IMAGE_MAX_BYTES_PER_IMAGE` is a claim about EVERY path that can put
 * bytes in the landing partition, and this is where that claim is checked.
 *
 * ## Why this file exists
 *
 * The constant is read back by the budget's own suite
 * (`landing-image-budget.test.ts`), which is right for what those cases assert -
 * the RELATIONSHIP between the charge and admission - and useless for the value
 * itself: a case that computes `BUDGET - CEILING` moves with the ceiling and
 * passes at any number. The only cases that constrain the number at all do it
 * implicitly, through `13 * CEILING > BUDGET`, which is a lower bound and says
 * nothing about an upper one.
 *
 * That is not hypothetical. An OSS merge substituted the paste ceiling
 * (`PREPARED_IMAGE_MAX_BYTES`, 3.75 MiB) for the real bound here, and every
 * test that read the constant back stayed green; what reddened was the
 * implicit `13 ×` arithmetic in four unrelated DRIVE RED cases, which reads as
 * those cases breaking rather than as the constant being wrong.
 *
 * ## What the constant has to be
 *
 * The largest blob any writer can land, because `rootByteCost` charges an
 * unmeasured resident root exactly this much - "the most it could possibly be
 * costing". Under-stating it admits more than `LANDING_IMAGE_BUDGET_BYTES` of
 * real bytes on a cold start, when EVERY root is unmeasured.
 *
 * The writers do not share one ceiling, which is the whole difficulty:
 *
 *  - paste / drop / structured-paste ingest / browser-annotation and
 *    canvas-annotation crops all
 *    prepare under `PREPARED_IMAGE_POLICY` and land at most
 *    `PREPARED_IMAGE_MAX_BYTES`;
 *  - the legacy-stash migration writes the old blob straight through with no
 *    ceiling of its own, so its bound is the STASH policy's - and that policy
 *    keeps an animated GIF/WebP verbatim up to `LEGACY_STASH_IMAGE_MAX_BYTES`,
 *    because an animation cannot be re-encoded frame-faithfully;
 *  - the cross-partition move re-writes bytes an earlier writer already
 *    admitted, so it cannot raise the bound.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { BOT_CONVERSATION_ATTACHMENT_MAX_BYTES } from "@traycer/protocol/host/bot/conversation-schemas";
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
 * Every production module that imports the `startImageWrite` BINDING from the
 * store, or `startImageWrites`, which begins an operation that stores its
 * images more than once.
 *
 * Keyed on the import rather than on the call text for two reasons. A write's
 * `.put(` is indistinguishable by text from any other `put`, and the name
 * appears inside comments and doc examples that do not call it. And the
 * import is what a new writer cannot avoid writing: there is no way to begin
 * a write without naming it here.
 *
 * The `^import` anchor is what keeps a commented-out import from counting: this
 * repo writes block comments with a leading ` * `, so a statement at column
 * zero is a real one.
 *
 * ## Why `startImageRestore` callers are not in this population
 *
 * They also write bytes into the partition (cloud draft recovery, the draft
 * blob transport, the stash restore, tab recovery), and they are deliberately
 * out of scope for the CEILING. A restore only stores bytes whose SHA-256
 * already matches a hash some document names, so it re-materializes a blob one
 * of the writers below already minted rather than minting a new one - it cannot
 * introduce a size that none of these ceilings allowed. It is the same argument
 * `landing-image-move.ts` carries in the list, and the reason its `bound` is
 * not its own number.
 *
 * Their transport caps are looser than this ceiling (cloud recovery refuses
 * above `MAX_RENDERED_PAYLOAD_BYTES`, 16 MiB), which is an outer bound on the
 * FETCH and not a claim that blobs that size exist. If a writer is ever added
 * that mints a blob larger than every ceiling here, it is the writer that has
 * to appear below, not the re-materializer.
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
  {
    path: "src/lib/bots/bot-box-draft-storage.ts",
    // No ceiling of its own: it stores the inline images a bot message box
    // holds, so its bound is what the box's ingest (`use-bot-box-images.ts`)
    // admits. A paste or drop prepares under PREPARED_IMAGE_POLICY. An image
    // node copied in whole is not prepared, and is refused above the bot
    // attachment cap.
    bound: BOT_CONVERSATION_ATTACHMENT_MAX_BYTES,
    why: "stores a bot box's inline images, which its ingest admits up to the bot attachment cap",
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
    // The control. If the two ever converge, every assertion above passes with
    // either constant and this file silently stops testing anything - the exact
    // shape that let the substitution through. Then the `max` is redundant and
    // this file should be re-derived, not deleted.
    //
    // #1979 deleted the prompt stash, which is where the larger of the two came
    // from. It did NOT retire the bound: that change MIGRATES existing stash
    // entries into start-page drafts, and `landing-image-import.ts` writes those
    // blobs through an image write verbatim. So the ceiling is still 5 MiB and still
    // earns it - but for a population that only shrinks, which is why the
    // constant is named for the legacy data rather than for a live policy.
    expect(LEGACY_STASH_IMAGE_MAX_BYTES).not.toBe(
      PREPARED_IMAGE_POLICY.byteCeiling,
    );
  });

  it("names every image writer, so a new writer cannot be added silently", () => {
    // A source enumeration rather than a type, because there is nothing in the
    // type system that says "this function's argument is bounded". A new
    // writer with a larger ceiling would raise the bound and nothing else in
    // the tree would notice; this reds until it is added to WRITERS with its
    // ceiling named.
    //
    // The enumeration runs over the TREE, not over `WRITERS`. Asserting that
    // each declared path begins a write only proves the list contains no
    // strangers - it is satisfied by a list of one, and says nothing about the
    // writer somebody adds next week, which is the entire population this file
    // exists to bound. The set has to be built from source and compared both
    // ways.
    const store = readSource("src/lib/composer/landing-image-store.ts");
    expect(store).toContain("export function startImageWrite(");

    const declared = [...new Set(WRITERS.map((writer) => writer.path))].sort();
    expect(declared.length).toBe(WRITERS.length);
    expect(actualImageWriters().sort()).toEqual(declared);
  });

  it("the enumeration discriminates - it is not matching every file it reads", () => {
    // The control this file needs, and the one its previous version lacked: an
    // enumeration that accidentally matched everything, or nothing, would still
    // satisfy a set comparison written against whatever it returned that day.
    //
    // `cloud-draft-image-recovery.ts` is the sharpest negative available. It
    // genuinely writes bytes into this partition, and it imports
    // `startImageRestore` from the very same module - so a predicate keyed on
    // the module path or on any prefix of the binding name would pull it in.
    // Only one keyed on the exact write bindings leaves it out.
    const recovery = "src/lib/drafts/cloud-draft-image-recovery.ts";
    expect(readSource(recovery)).toContain("startImageRestore");
    expect(actualImageWriters()).not.toContain(recovery);

    // And the walk really did read the tree, rather than returning an empty set
    // that would make the comparison above vacuous.
    expect(productionSources().length).toBeGreaterThan(500);
    expect(productionSources()).toContain(recovery);
  });
});

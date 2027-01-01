/**
 * Regression guard for the gesture-teardown bug.
 *
 * Two early returns in `handleDragEnd` - the sidebar reparent commit and the
 * composer attachment drop - performed only PART of the teardown every other
 * exit performed. Both are ordinary supported gestures
 * (`composer-attachment-drop-zone` accepts any source
 * `mentionAttachmentFromDragSource` resolves, and that handles
 * `ARTIFACT_TAB_DND_TYPE`), and both left module-scoped state alive into the
 * NEXT drag:
 *
 *   `activeTileDrag`         `rootDragOverlayModifier` tests it BEFORE deciding
 *                            the drag kind, so the next drag of ANY kind is
 *                            positioned with the dead tile's grab offset.
 *   `promotedPreviewOnDrag`  a later Esc runs `restorePreviewInTab` against a
 *                            stale tile, re-marking an unrelated promoted tile
 *                            as a preview - the residual the promote/restore
 *                            pair exists to prevent, inverted.
 *
 * WHY THIS IS A SOURCE-SHAPE TEST AND NOT A DRIVEN GESTURE. Reaching either
 * early return requires dnd-kit to resolve `event.over` to the relevant
 * droppable, and `epicRootCollisionDetection` gates on `pointerWithin`, which
 * reads dnd-kit's OWN measured `droppableRects` rather than live
 * `getBoundingClientRect()`. Under jsdom those measure as zero and stubbing the
 * element's rect does not reach them, so a driven composer drop never produces
 * an `over` and the branch is unreachable from a test. A driven test that could
 * not enter the branch would pass without exercising anything - which is the
 * failure mode this project spent five sprints refusing.
 *
 * So this asserts the STRUCTURAL property the fix establishes instead: teardown
 * exists in exactly one place and every exit routes through it. That is checkable,
 * it fails loudly if someone re-adds a partial teardown, and it is the same
 * source-shape guard style as `muted-fill-on-raised-surface-lint.test.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PROVIDER = join(
  process.cwd(),
  "src/components/epic-canvas/dnd/root-dnd-provider.tsx",
);

const TEARDOWN_ASSIGNMENTS = [
  "activeTileDrag = null",
  "activeHeaderStripSession = null",
  "promotedPreviewOnDrag = null",
] as const;

function providerSource(): string {
  return readFileSync(PROVIDER, "utf8");
}

/**
 * Match either Prettier layout at the opening bracket so changes to unrelated
 * hook dependencies cannot break the teardown check.
 */
function callbackBody(source: string, declaration: string): string {
  const start = source.indexOf(declaration);
  expect(start, `"${declaration}" not found`).toBeGreaterThan(-1);
  const end = source.slice(start).search(/\n {2}\}, \[|\n {4}\[/);
  expect(
    end,
    `no closing dependency array after "${declaration}"`,
  ).toBeGreaterThan(0);
  return source.slice(start, start + end);
}

function endGestureBody(source: string): string {
  return callbackBody(source, "const endGesture = useCallback(");
}

describe("gesture teardown is centralised", () => {
  it("endGesture clears every piece of cross-gesture state", () => {
    const body = endGestureBody(providerSource());
    for (const assignment of TEARDOWN_ASSIGNMENTS) {
      expect(body).toContain(assignment);
    }
    // A missed store reset publishes the old drag into the next gesture.
    expect(body).toContain("dragEnded()");
  });

  it("no teardown assignment appears outside endGesture", () => {
    // Separate teardown blocks can drift on early returns.
    const source = providerSource();
    const body = endGestureBody(source);
    for (const assignment of TEARDOWN_ASSIGNMENTS) {
      const total = source.split(assignment).length - 1;
      const inside = body.split(assignment).length - 1;
      expect(
        total,
        `"${assignment}" should be assigned only inside endGesture`,
      ).toBe(inside);
    }
  });

  it("every drag-end exit and the cancel path call endGesture", () => {
    const source = providerSource();
    const dragEndStart = source.indexOf("const handleDragEnd = useCallback(");
    expect(dragEndStart).toBeGreaterThan(-1);
    // Count five drag-end exits plus cancel, independent of the dependency
    // list.
    const cancelBody = callbackBody(
      source,
      "const handleDragCancel = useCallback(",
    );
    const cancelStart = source.indexOf(cancelBody);
    const lifecycle = source.slice(
      dragEndStart,
      cancelStart + cancelBody.length,
    );
    // detach, reparent, composer attachment, Bots list drop, main fall-through, cancel.
    const calls = lifecycle.split("endGesture();").length - 1;
    expect(calls).toBe(6);

    // Counts cannot prove teardown precedes each return. Check new exits
    // manually and update both counts together.
    const dragEndBody = source.slice(
      dragEndStart,
      source.indexOf("const handleDragCancel", dragEndStart),
    );
    const returns = dragEndBody
      .split("\n")
      .filter((line) => line.trim() === "return;");
    expect(returns.length).toBe(4);
  });
});

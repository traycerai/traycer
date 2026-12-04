# OSS guarded-tap tests — scratch only

**Base:** `traycerai/traycer@e7b6abfa1ffab92e89b08f16a8ceba5b38c2a107`.
Read root `AGENTS.md` and `clients/gui-app/AGENTS.md` at that exact ref.
Existing relevant suite is
`clients/gui-app/src/lib/browser-view/sessions/__tests__/screencast-composition-commit.test.tsx`;
its harness drives the real `ScreencastController` through DOM pointer events
and records emitted `BrowserScreencastClientFrame`s.

This is a test-only scratch proposal. Current base has no guardedTap/result
contract or client result handler, so it cannot be made runnable without the
approved production API landing. No tests run.

## Parameterized fast-tap click-chain test

Add to `describe("a press while the keyboard composes", ...)`, reusing
`mountController`, `armViaGesture`, `compose`, `composeTo`, `press`,
`pageInput`, and `pointerFrames`:

```tsx
it.each(["before-second", "after-second"] as const)(
  "keeps two fast taps at click count 1 when guarded result arrives %s, then chains an ordinary tap",
  (resultTiming) => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    controller.notePresentedFrame(presentedAt(7));
    compose(imeInput, "cat");

    press(overlay, "touch");
    const guardedDown = sent.find(
      (frame) => frame.kind === "pointer" && frame.guardedTap !== undefined,
    );
    expect(guardedDown?.kind).toBe("pointer");
    if (guardedDown?.kind !== "pointer" || guardedDown.guardedTap === undefined) {
      throw new Error("The first composed touch tap must be guarded");
    }
    const deliverResult = (): void => {
      controller.noteGuardedTapResult({
        kind: "guardedTapResult",
        hasBinaryPayload: false,
        armEpoch: guardedDown.armEpoch,
        seq: guardedDown.seq,
        outcome: "applied",
      });
    };
    if (resultTiming === "before-second") {
      deliverResult();
    }
    press(overlay, "touch");
    if (resultTiming === "after-second") {
      deliverResult();
    }

    expect(pointerFrames(sent).filter((frame) => frame.type === "down").map(
      (frame) => frame.clickCount,
    )).toEqual([1, 1]);

    // After result resolution, a later ordinary tap can chain normally.
    press(overlay, "touch");
    expect(pointerFrames(sent).filter((frame) => frame.type === "down").map(
      (frame) => frame.clickCount,
    )).toEqual([1, 1, 2]);
  },
);
```

The result uses the real `controller.noteGuardedTapResult` entry point and the
actual guarded down's `armEpoch` and `seq`, so it tests correlation without a
test-only API. Result timing must not alter click count: first guarded tap and
second quick ordinary tap each count 1; a later ordinary tap chains to 2.
Keep a separate existing ordinary no-composition repeat test unchanged as the
baseline for ordinary click counting. The handoff's accepted OSS production
scratch implements this result method and the normal `useScreencastSession`
server-frame route; apply against that implementation branch, not the older
`e7b6abf` source snapshot.

## Other cuts requested by host streams

- **Queued non-primary touch:** add only if the current pointer-event harness
  can queue a second pointer id while the first press is pending. Expected:
  the non-primary touch emits no guarded text/down/up and does not disturb the
  first tap. If that requires a new fake-only queue seam, defer it to the real
  multi-touch integration lane.
- **Aim alignment:** protocol draft shape is `guardedTap.viewportEpoch` for
  video, with inner epoch equal to outer `viewportEpoch` and inner
  `castSequence` omitted; for JPEG the inner `castSequence` equals the outer
  numeric cast sequence. Add accepted aligned cases and shape-valid mismatch
  cases using the existing fixture's `presentedAt`/video epoch helpers.
  Mismatch uses legacy separate text/down/up; production phone bundles only
  exact alignment. No mismatched composition may be silently retargeted.
- **Legacy blur key release:** in the existing controller/transport test,
  preserve exact emitted order: standalone `insertText`, forwarded code-less
  `keyUp` owed by focus blur, then ordinary pointer `down`, `up`. Assert each
  frame, since the release must not overtake the press or disappear.

## Runnable command after API lands

From `traycer/clients/gui-app/`:

```sh
bunx vitest run src/lib/browser-view/sessions/__tests__/screencast-composition-commit.test.tsx
```

Before converting this scratch proposal into an applicable patch, identify the
actual controller entry point for `guardedTapResult`, click-chain state
handling, and the harness mechanism for injecting result frames. Do not guess
the API or add production changes here.

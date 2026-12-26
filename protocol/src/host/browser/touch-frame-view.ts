import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { browserFieldRectSchema } from "@traycer/protocol/host/browser/field-reader";
import { z } from "zod";

/** A caret or element box, as the viewer is told it. */
type Box = z.infer<typeof browserFieldRectSchema>;

type Point = { readonly x: number; readonly y: number };

/**
 * How one document shows the px of another in a frame of it: where their
 * corner is, how large one of them is, and the part of itself they can show
 * in. `zoom` is the outer document's own, by its visual viewport.
 */
export const frameViewSchema = lazySchema(() =>
  z
    .object({
      x: z.number(),
      y: z.number(),
      scale: z.number().positive(),
      zoom: z.number().positive(),
      clip: z
        .object({
          left: z.number(),
          top: z.number(),
          right: z.number(),
          bottom: z.number(),
        })
        .strict()
        .nullable(),
    })
    .strict(),
);
export type FrameView = z.infer<typeof frameViewSchema>;

export function outOfFrame(view: FrameView, { x, y }: Point): Point {
  return { x: view.x + x * view.scale, y: view.y + y * view.scale };
}

export function intoFrame(view: FrameView, { x, y }: Point): Point {
  return { x: (x - view.x) / view.scale, y: (y - view.y) / view.scale };
}

function around(outer: FrameView, inner: FrameView): FrameView {
  const { clip } = inner;
  const corner = clip && outOfFrame(outer, { x: clip.left, y: clip.top });
  const end = clip && outOfFrame(outer, { x: clip.right, y: clip.bottom });
  return {
    ...outOfFrame(outer, inner),
    scale: outer.scale * inner.scale,
    zoom: outer.zoom,
    clip:
      corner === null || end === null
        ? outer.clip
        : {
            left: Math.max(corner.x, outer.clip?.left ?? -Infinity),
            top: Math.max(corner.y, outer.clip?.top ?? -Infinity),
            right: Math.min(end.x, outer.clip?.right ?? Infinity),
            bottom: Math.min(end.y, outer.clip?.bottom ?? Infinity),
          },
  };
}

/** Frames within frames, the outermost first; `null` once one has no view. */
export function viewThrough(
  views: readonly (FrameView | null)[],
): FrameView | null {
  return views.reduce((outer, inner) => outer && inner && around(outer, inner));
}

/** The part of a frame's box that can show. */
export function boxOutOfFrame(view: FrameView, box: Box): Box {
  const { x, y } = outOfFrame(view, box);
  const left = Math.max(x, view.clip?.left ?? -Infinity);
  const top = Math.max(y, view.clip?.top ?? -Infinity);
  const right = Math.min(
    x + box.width * view.scale,
    view.clip?.right ?? Infinity,
  );
  const bottom = Math.min(
    y + box.height * view.scale,
    view.clip?.bottom ?? Infinity,
  );
  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

/** A selection's end; one that is scrolled out of the frame stays at its edge. */
export function caretOutOfFrame(view: FrameView, caret: Box): Box {
  const { x, y } = outOfFrame(view, caret);
  const height = caret.height * view.scale;
  const { clip } = view;
  return {
    x: clip === null ? x : Math.min(Math.max(x, clip.left), clip.right),
    y:
      clip === null ? y : Math.min(Math.max(y, clip.top - height), clip.bottom),
    width: caret.width * view.scale,
    height,
  };
}

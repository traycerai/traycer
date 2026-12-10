import { createContext } from "react";

/**
 * The tallest element the browser lays out, in CSS pixels at the current zoom.
 *
 * Measured rather than tabled: Chromium caps layout at 16,777,216 px at 100%
 * zoom and the cap shrinks as zoom grows (13,421,773 px at 125%), and the
 * engines the app runs in do not share one figure. The probe lays out an
 * element far taller than any cap and reads back what the engine kept.
 *
 * Read once per device pixel ratio, which is what a zoom change moves. A
 * document that lays nothing out (a test environment) measures nothing, and
 * that reads as no cap at all.
 */
let measured: { readonly ratio: number; readonly cap: number } | null = null;

/** A height every engine lays out exactly, far under any cap. */
const CONTROL_HEIGHT_PX = 1000;

export function elementHeightCap(): number {
  const ratio = window.devicePixelRatio;
  if (measured?.ratio === ratio) return measured.cap;
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:absolute;top:0;left:0;width:1px;height:1px;overflow:hidden;visibility:hidden;pointer-events:none";
  const tall = document.createElement("div");
  tall.style.height = `${String(CONTROL_HEIGHT_PX)}px`;
  probe.append(tall);
  document.body.append(probe);
  // An engine that lays out reports a short child's height exactly; a shim
  // that answers every element with one fixed figure does not.
  const laysOut = probe.scrollHeight === CONTROL_HEIGHT_PX;
  tall.style.height = "1000000000px";
  const kept = probe.scrollHeight;
  probe.remove();
  const cap = laysOut && kept > 0 ? kept : Number.POSITIVE_INFINITY;
  measured = { ratio, cap };
  return cap;
}

/**
 * Overrides the measured cap for the transcripts below it. A browser spec
 * needs a chat taller than the cap, and a cap of a few thousand pixels makes
 * a few hundred rows one; nothing in the app provides it.
 */
export const ElementHeightCapOverrideContext = createContext<number | null>(
  null,
);

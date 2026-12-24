import {
  createContext,
  use,
  useCallback,
  useLayoutEffect,
  type RefObject,
} from "react";
import { toast } from "sonner";
import { CHAT_STREAM_RECONNECTING_COPY } from "@/components/chat/composer/chat-composer-delivery-status";
import { HOSTED_TILE_RECORD_SELECTOR } from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * What a surface refuses while its task has no session to act on.
 *
 * - `"acts"`: every control. Its text fields stay live, so a person typing
 *   keeps the caret, the selection, the word being composed and every letter.
 * - `"acts-under-card"`: the same under the task's card with Retry. The card
 *   says why, so a refused key says nothing.
 * - `"all"`: everything. The surface is inert, and a browser takes the caret
 *   out of an inert field and does not give it back.
 */
export type SurfaceHold = "none" | "acts" | "acts-under-card" | "all";

/** What the state of the task's session holds. */
export function useSessionHold(): SurfaceHold {
  const presentation = use(EpicSessionPresentationContext);
  if (presentation === null || presentation.kind === "ready") return "none";
  return presentation.kind === "establishing" ||
    presentation.successorPending === true
    ? "acts"
    : "acts-under-card";
}

/**
 * The hold on the surface a component is drawn in. What a key in a live text
 * field starts - Send, Save of an edited message, an answer - has no control
 * to hold, so it asks here.
 */
export const SurfaceHoldContext = createContext<SurfaceHold>("none");

/** What a held key says, or `null` where something in view says it already. */
export function heldActHint(hold: SurfaceHold): string | null {
  return hold === "acts" ? CHAT_STREAM_RECONNECTING_COPY : null;
}

export function sayActHeld(hold: SurfaceHold): void {
  const hint = heldActHint(hold);
  if (hint !== null) toast.info(hint, { id: "chat-act-held" });
}

/** Whether the gesture must wait; when it must, the person is told why. */
export function useRefuseHeldAct(): () => boolean {
  const hold = use(SurfaceHoldContext);
  return useCallback(() => {
    sayActHeld(hold);
    return hold !== "none";
  }, [hold]);
}

/**
 * Whether a tab's body is inert under `hold`. A New bot's or New thread's tab
 * holds its own controls, and a document stays live until the task's card is
 * over it.
 */
export function tabBodyInert(
  kind: EpicCanvasTileRef["type"],
  hold: SurfaceHold,
): boolean {
  if (hold === "none" || kind === "chat-draft") return false;
  return !isMarkdownArtifactKind(kind) || hold === "acts-under-card";
}

const TEXT_FIELD_SELECTOR = [
  "input:not([type='button']):not([type='checkbox']):not([type='radio']):not([type='submit']):not([type='reset'])",
  "textarea",
  "[contenteditable='true']",
  "[role='textbox']",
].join(",");

/** `TEXT_FIELD_SELECTOR` for the pointer, over a class that shows a control on hover. */
const TEXT_FIELDS_ONLY_POINTER_CLASS =
  "[&_*]:pointer-events-none! [&_:is(input:not([type=button],[type=checkbox],[type=radio],[type=submit],[type=reset]),textarea,[contenteditable=true],[role=textbox])]:pointer-events-auto! [&_:is([contenteditable=true],[role=textbox])_*]:pointer-events-auto!";

function isTextField(element: Element): boolean {
  return element.closest(TEXT_FIELD_SELECTOR) !== null;
}

/**
 * Holds the surface `elementRef` names. The listeners are the element's own,
 * not React's: a chat's lower rows are drawn into the record's dock through a
 * portal, whose React events pass the dock by.
 */
export function useSurfaceHold(
  hold: SurfaceHold,
  elementRef: RefObject<HTMLElement | null>,
): { readonly inert: boolean; readonly className: string | null } {
  const fieldsLive = hold === "acts" || hold === "acts-under-card";
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (!fieldsLive || element === null) return undefined;
    const record = element.closest(HOSTED_TILE_RECORD_SELECTOR) ?? element;
    const dropFromControl = (focused: EventTarget | null): void => {
      if (
        focused instanceof HTMLElement &&
        element.contains(focused) &&
        !isTextField(focused)
      )
        focused.blur();
    };
    dropFromControl(document.activeElement);

    // Tab still reaches the held controls, and goes on from there: a person
    // can leave the field for Retry, and no key presses a control on the way.
    const onFocusIn = (event: FocusEvent): void =>
      dropFromControl(event.target);
    // A press on a held control would take the caret out of the field.
    const onMouseDown = (event: MouseEvent): void => {
      if (
        event.target instanceof Element &&
        !isTextField(event.target) &&
        record.contains(document.activeElement)
      )
        event.preventDefault();
    };
    const onSubmit = (event: SubmitEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      sayActHeld(hold);
    };
    element.addEventListener("focusin", onFocusIn);
    element.addEventListener("mousedown", onMouseDown);
    element.addEventListener("submit", onSubmit, true);
    return () => {
      element.removeEventListener("focusin", onFocusIn);
      element.removeEventListener("mousedown", onMouseDown);
      element.removeEventListener("submit", onSubmit, true);
    };
  }, [elementRef, fieldsLive, hold]);
  return {
    inert: hold === "all",
    className: fieldsLive ? TEXT_FIELDS_ONLY_POINTER_CLASS : null,
  };
}

// jsdom's own browser code, which fires an event as a browser does: trusted,
// as no page script's `dispatchEvent` can make one.
declare module "jsdom/lib/generated/idl/utils.js" {
  /** The record behind a jsdom node, which jsdom's browser code targets. */
  export function implForWrapper(wrapper: object): object | null;
}

declare module "jsdom/lib/generated/idl/Event.js" {
  export function createImpl(...args: readonly unknown[]): object;
}

declare module "jsdom/lib/generated/idl/KeyboardEvent.js" {
  export function createImpl(...args: readonly unknown[]): object;
}

declare module "jsdom/lib/jsdom/living/helpers/events.js" {
  /** The DOM spec's "fire an event"; false when a listener prevented it. */
  export function fireAnEvent(
    type: string,
    target: object,
    eventInterface: object,
    attributes: KeyboardEventInit | EventInit,
  ): boolean;
}

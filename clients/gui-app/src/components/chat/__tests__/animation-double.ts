/**
 * jsdom has no Web Animations. The earlier conversation divider draws itself in
 * with `animate` on its rules and its label when the fold arrives, and cancels
 * them when it leaves. A test that folds an old chat with motion on installs
 * this for the length of one case: `Element.prototype.animate` returns what the
 * divider reads of an animation (`cancel`), and `restore` puts jsdom back.
 */

export interface AnimationDoubles {
  restore(): void;
}

export function installAnimationDouble(): AnimationDoubles {
  const original = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "animate",
  );
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    writable: true,
    value: () => ({ cancel: (): void => undefined }),
  });
  return {
    restore: () => {
      if (original === undefined) {
        Reflect.deleteProperty(Element.prototype, "animate");
      } else {
        Object.defineProperty(Element.prototype, "animate", original);
      }
    },
  };
}

import {
  use,
  useCallback,
  useState,
  useSyncExternalStore,
  type RefCallback,
} from "react";
import {
  ComposerNarrowContext,
  NARROW_BREAKPOINT_PX,
} from "@/components/home/composer/composer-narrow-context-internal";

export function useIsComposerNarrow(): boolean {
  return use(ComposerNarrowContext);
}

/**
 * Each observed composer's answer. It is read from the element when the
 * composer mounts, then taken from every ResizeObserver delivery's border box.
 * A render reads this rather than the element: the width is a layout read,
 * and composers render on every tab switch. A transform does not scale the
 * delivered box, so a composer that mounts inside a zooming dialog has its
 * scaled first reading replaced by the observer's first delivery.
 */
const narrowByElement = new WeakMap<Element, boolean>();

function readNarrow(element: Element): boolean {
  const narrow = element.getBoundingClientRect().width < NARROW_BREAKPOINT_PX;
  narrowByElement.set(element, narrow);
  return narrow;
}

export function useComposerNarrowObserver(): {
  ref: RefCallback<HTMLDivElement>;
  isNarrow: boolean;
} {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const ref = useCallback((nextElement: HTMLDivElement | null) => {
    setElement((current) => (current === nextElement ? current : nextElement));
  }, []);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (element === null) return () => {};
      const observer = new ResizeObserver((entries) => {
        const box = entries.at(-1)?.borderBoxSize[0];
        if (box === undefined) readNarrow(element);
        else
          narrowByElement.set(element, box.inlineSize < NARROW_BREAKPOINT_PX);
        onStoreChange();
      });
      observer.observe(element);
      return () => {
        observer.disconnect();
      };
    },
    [element],
  );
  const getSnapshot = useCallback(
    () =>
      element === null
        ? false
        : (narrowByElement.get(element) ?? readNarrow(element)),
    [element],
  );
  const getServerSnapshot = useCallback(() => false, []);
  const isNarrow = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );

  return { ref, isNarrow };
}

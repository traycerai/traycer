import { useCallback, useState, type RefCallback } from "react";

/**
 * Whether the two names and the time of the heading that takes the returned ref
 * stand on one line, as they are laid out.
 */
export function useIsOneLine(): readonly [
  ref: RefCallback<HTMLDivElement>,
  isOneLine: boolean,
] {
  const [isOneLine, setIsOneLine] = useState(true);
  const ref = useCallback((heading: HTMLDivElement) => {
    const read = (): void => {
      const [first, ...others] = Array.from(
        heading.querySelectorAll("[data-comm-graph-heading-part]"),
        (part) => part.getBoundingClientRect(),
      );
      const middle = first.top + first.height / 2;
      setIsOneLine(
        others.every(({ bottom, top }) => top <= middle && middle <= bottom),
      );
    };
    read();
    // Another line makes it higher, and each form of the panel gives it another
    // width.
    const observer = new ResizeObserver(read);
    observer.observe(heading);
    return () => observer.disconnect();
  }, []);
  return [ref, isOneLine];
}

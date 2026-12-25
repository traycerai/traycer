import { useCallback, useState } from "react";

/**
 * Whether an element is laid out narrower than `width`, as a ref for it and
 * the answer. An element without a layout is not.
 */
export function useNarrowerThan(
  width: number,
): readonly [(node: HTMLElement | null) => (() => void) | undefined, boolean] {
  const [narrower, setNarrower] = useState(false);
  const ref = useCallback(
    (node: HTMLElement | null) => {
      if (node === null) return undefined;
      const read = (): void =>
        setNarrower(node.clientWidth > 0 && node.clientWidth < width);
      read();
      const observer = new ResizeObserver(read);
      observer.observe(node);
      return () => observer.disconnect();
    },
    [width],
  );
  return [ref, narrower];
}

import { useCallback, useState, type RefCallback } from "react";

/**
 * Whether the two ends of the direction label that takes the returned ref stand
 * on one line, as they are laid out.
 *
 * On one line the label is as high as the higher end, and on two as high as
 * both together. So the answer cannot change without the size of one of the
 * three, which are what is observed.
 */
export function useIsOneLine(): readonly [
  ref: RefCallback<HTMLSpanElement>,
  isOneLine: boolean,
] {
  const [isOneLine, setIsOneLine] = useState(true);
  const ref = useCallback((label: HTMLSpanElement) => {
    const [sender, receiver] = label.children;
    const read = (): void => {
      const { height, top } = sender.getBoundingClientRect();
      const middle = top + height / 2;
      const other = receiver.getBoundingClientRect();
      setIsOneLine(other.top <= middle && middle <= other.bottom);
    };
    read();
    const observer = new ResizeObserver(read);
    for (const element of [label, sender, receiver]) observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, isOneLine];
}

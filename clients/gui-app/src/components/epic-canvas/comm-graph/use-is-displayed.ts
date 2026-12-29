import { useCallback, useState } from "react";

/**
 * Whether the style sheet displays the element that takes the returned ref, for
 * what a container query decides and a class alone cannot do.
 */
export function useIsDisplayed(): readonly [
  ref: (element: HTMLElement) => () => void,
  isDisplayed: boolean,
] {
  const [isDisplayed, setIsDisplayed] = useState(true);
  const ref = useCallback((element: HTMLElement) => {
    const read = (): void => {
      setIsDisplayed(getComputedStyle(element).display !== "none");
    };
    read();
    // An element that stops or starts being displayed changes its size.
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, isDisplayed];
}

export type ObserveSweepRow = (
  node: Element,
  setVisible: (visible: boolean) => void,
) => () => void;

// A row touching the scroll edge can already be intersecting at zero area.
// A positive threshold delivers both entry into and exit from visible area.
const MIN_VISIBLE_RATIO = 0.001;

/** Browse and search can contain the whole fleet. Share one observer per visit. */
export function createSweepRowObserver(): ObserveSweepRow {
  const listeners = new WeakMap<Element, (visible: boolean) => void>();
  if (typeof IntersectionObserver === "undefined") return () => () => {};
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        listeners.get(entry.target)?.(
          entry.isIntersecting && entry.intersectionRatio >= MIN_VISIBLE_RATIO,
        );
      }
    },
    { threshold: MIN_VISIBLE_RATIO },
  );
  return (node, setVisible) => {
    listeners.set(node, setVisible);
    observer.observe(node);
    return () => {
      listeners.delete(node);
      observer.unobserve(node);
    };
  };
}

import {
  createContext,
  use,
  useCallback,
  useState,
  type ReactNode,
} from "react";
import { headerTabTitleForAvailableWidth } from "./header-tab-title-display";

interface Label {
  readonly node: HTMLSpanElement;
  readonly title: string;
  readonly display: (text: string) => void;
}

// One measurement pass per strip, including split panes with different widths.
// Register the actual labels so renaming, closing and resizing all recompute
// the same set without changing the names used for drag, hover or navigation.
type RegisterLabel = (label: Label) => () => void;

function createTracker(): RegisterLabel {
  const labels = new Set<Label>();
  let observer: ResizeObserver | undefined;
  let removalPending = false;
  function measure() {
    const active = Array.from(labels);
    if (!active.length) return;
    const widths = active.map(({ node }) => node.clientWidth);
    if (active.length === 1 || !widths.some(Boolean)) {
      for (const label of active) label.display(label.title);
      return;
    }
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    const fonts = active.map(({ node }) => getComputedStyle(node).font);
    const titles = headerTabTitleForAvailableWidth(
      active.map((label) => label.title),
      widths,
      (text, index) => {
        context.font = fonts[index];
        return context.measureText(text).width;
      },
    );
    active.forEach((label, index) => label.display(titles[index]));
  }
  return (label: Label) => {
    observer ??= new ResizeObserver(measure);
    labels.add(label);
    observer.observe(label.node);
    return () => {
      labels.delete(label);
      observer?.unobserve(label.node);
      if (!labels.size || removalPending) return;
      removalPending = true;
      queueMicrotask(() => {
        removalPending = false;
        measure();
      });
    };
  };
}

const StripLabels = createContext<RegisterLabel | null>(null);

export function HeaderTabLabels({
  children,
}: {
  readonly children: ReactNode;
}) {
  const [register] = useState(createTracker);
  return <StripLabels value={register}>{children}</StripLabels>;
}

export function HeaderTabLabel({ title }: { readonly title: string }) {
  const register = use(StripLabels);
  const [shown, setShown] = useState({ title, text: title });
  const ref = useCallback(
    (node: HTMLSpanElement | null) => {
      if (!node || !register) return;
      return register({
        node,
        title,
        display: (text) =>
          setShown((old) =>
            old.title === title && old.text === text ? old : { title, text },
          ),
      });
    },
    [register, title],
  );
  const abbreviated = shown.title === title && shown.text !== title;
  return (
    <span
      ref={ref}
      className="header-tab-title-text"
      data-abbreviated={abbreviated || undefined}
    >
      {abbreviated ? (
        <>
          <span aria-hidden="true">{shown.text}</span>
          <span className="sr-only">{title}</span>
        </>
      ) : (
        title
      )}
    </span>
  );
}

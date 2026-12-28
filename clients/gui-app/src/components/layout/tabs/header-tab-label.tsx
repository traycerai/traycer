import {
  createContext,
  use,
  useCallback,
  useState,
  type ReactNode,
} from "react";
import { distinctTabEndings } from "./header-tab-title-display";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

interface Label {
  readonly node: HTMLSpanElement;
  readonly title: string;
  readonly header: boolean;
}

type RegisterLabel = (label: Label) => () => void;

// Measure the original text in its own font. The shortened copy is absolutely
// positioned, so neither its length nor a hover can resize the natural title.
function measure(labels: Set<Label>) {
  const clipped = new Map<string, Label>();
  for (const label of labels) {
    const { node, title } = label;
    const width = node.clientWidth;
    if (width && node.scrollWidth > width) clipped.set(title, label);
  }
  const range = document.createRange();
  const fade =
    parseFloat(getComputedStyle(document.documentElement).fontSize) * 1.25;
  const endings = distinctTabEndings([...clipped.keys()], (title, ending) => {
    const label = clipped.get(title);
    const text = label?.node.lastElementChild?.firstChild;
    if (!label || !(text instanceof Text)) return ending ?? title;
    // Hover only shrinks the beginning. Always compare the normal widths.
    const width = label.header
      ? (label.node.parentElement?.clientWidth ?? label.node.clientWidth)
      : label.node.clientWidth;
    const dots = label.node.children[1].getBoundingClientRect().width;
    const cut = ending === null && label.header ? fade : dots;
    const limit = ending === null ? width : width * 0.7;
    const part = ending ?? title;
    const start = title.length - part.length;
    range.setStart(text, start);
    const size = (length: number) => {
      range.setEnd(text, start + length);
      return range.getBoundingClientRect().width;
    };
    if (size(part.length) <= limit) return part;
    const boundaries = Array.from(
      graphemes.segment(part),
      (letter) => letter.index,
    );
    let low = 0,
      high = boundaries.length;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (size(boundaries[mid]) + cut <= limit) low = mid;
      else high = mid;
    }
    return part.slice(0, boundaries[low]) + "…";
  });
  for (const { node, title } of labels) {
    const overlay = node.firstElementChild;
    if (!overlay) continue;
    const end = endings.get(title);
    if (!end) overlay.removeAttribute("data-end");
    else if (overlay.getAttribute("data-end") !== end)
      overlay.setAttribute("data-end", end);
  }
}

function createTracker(): RegisterLabel {
  const labels = new Set<Label>();
  let observer: ResizeObserver | undefined;
  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (labels.size) measure(labels);
    });
  }
  return (label) => {
    observer ??= new ResizeObserver(schedule);
    // Web fonts can replace a wider fallback without resizing the strip.
    if (!labels.size && typeof FontFaceSet !== "undefined")
      document.fonts.addEventListener("loadingdone", schedule);
    labels.add(label);
    observer.observe(label.node);
    schedule();
    return () => {
      labels.delete(label);
      if (!labels.size && typeof FontFaceSet !== "undefined")
        document.fonts.removeEventListener("loadingdone", schedule);
      observer?.unobserve(label.node);
      schedule();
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

export function HeaderTabLabel({
  title,
  className,
}: {
  readonly title: string;
  readonly className?: string;
}) {
  const register = use(StripLabels);
  const header = className === undefined;
  const ref = useCallback(
    (node: HTMLSpanElement | null) => {
      if (node && register) return register({ node, title, header });
    },
    [register, title, header],
  );
  return (
    <span
      ref={ref}
      className={className ?? "header-tab-title-text"}
      data-title={title}
    >
      <span aria-hidden="true" className="tab-title-split" data-title={title} />
      <span aria-hidden="true" className="tab-title-cut" />
      <span>{title}</span>
    </span>
  );
}

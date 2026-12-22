import { useRef, useState, type ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";

export function TruncatedTextWithTooltip(props: {
  readonly text: string;
  readonly className: string;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement | null>(null);
  return (
    <TooltipWrapper
      label={props.text}
      side="top"
      sideOffset={4}
      align="center"
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setOpen(false);
          return;
        }
        const el = ref.current;
        setOpen(el !== null && el.scrollWidth > el.clientWidth);
      }}
    >
      <span ref={ref} className={props.className}>
        {props.text}
      </span>
    </TooltipWrapper>
  );
}

export function OverflowButtonTooltip(props: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLSpanElement | null>(null);
  return (
    <TooltipWrapper
      label={props.label}
      side="top"
      sideOffset={4}
      align="center"
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setOpen(false);
          return;
        }
        const host = containerRef.current;
        const target = host?.querySelector<HTMLElement>(".truncate") ?? host;
        setOpen(target !== null && target.scrollWidth > target.clientWidth);
      }}
    >
      <span ref={containerRef} className="inline-flex max-w-full min-w-0">
        {props.children}
      </span>
    </TooltipWrapper>
  );
}

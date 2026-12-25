import { Popover as Radix } from "radix-ui";
import type { ComponentProps } from "react";

export function Button({
  children,
  onClick,
  disabled,
  className,
}: ComponentProps<"button">) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`min-h-11 rounded-full bg-foreground/8 px-5 text-ui-base font-semibold active:opacity-50 disabled:opacity-40 ${className ?? ""}`}
    >
      {children}
    </button>
  );
}

/** The system's own activity indicator, as the rest of the app shows. */
export function AgentSpinningDots() {
  return (
    <span className="activity" aria-hidden>
      {Array.from({ length: 8 }, (_, at) => (
        <i
          key={at}
          style={{
            transform: `rotate(${at * 45}deg) translateY(-6px)`,
            animationDelay: `${(at - 8) / 8}s`,
          }}
        />
      ))}
    </span>
  );
}

export const Popover = Radix.Root;
export const PopoverAnchor = Radix.Anchor;

export function PopoverContent({
  children,
  layout: _layout,
  appearance: _appearance,
  ...props
}: ComponentProps<typeof Radix.Content> & {
  readonly layout: string;
  readonly appearance: string;
}) {
  return (
    <Radix.Portal>
      <Radix.Content
        {...props}
        className="z-50 flex w-fit max-w-(--radix-popover-content-available-width) items-center gap-0.5 rounded-full bg-popover/95 p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/10 outline-hidden backdrop-blur-md"
      >
        {children}
      </Radix.Content>
    </Radix.Portal>
  );
}

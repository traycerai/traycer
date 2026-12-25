import type { ComponentProps } from "react";
export {
  AgentSpinningDots,
  AgentSpinningDots as MutedAgentSpinner,
} from "../../../tools/page/shims/controls";
import { cn } from "@/lib/utils";

export function Button({
  variant: _variant,
  size: _size,
  className,
  ...props
}: ComponentProps<"button"> & {
  readonly variant: string;
  readonly size: string;
}) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-ui-sm font-medium active:opacity-50 disabled:opacity-40 [&_svg]:size-5",
        className,
      )}
    />
  );
}

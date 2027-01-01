import type { ComponentProps } from "react";

import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

// Desktop search fields, address bars and path pickers default to `sm`
// because they don't need the bare input's 16px mobile sizing.
function InputGroupInput({
  className,
  size,
  ...props
}: Omit<ComponentProps<typeof Input>, "variant">) {
  return (
    <Input
      data-slot="input-group-control"
      variant="bare"
      size={size ?? "sm"}
      className={cn("flex-1", className)}
      {...props}
    />
  );
}

export { InputGroupInput };

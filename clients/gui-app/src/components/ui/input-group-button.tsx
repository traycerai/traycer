import type { ComponentProps } from "react";

import { Button } from "@/components/ui/button";

function InputGroupButton({
  type,
  variant,
  size,
  ...props
}: Omit<ComponentProps<typeof Button>, "size"> & {
  readonly size: "xs" | "sm" | "icon-xs" | "icon-xs-touch" | "icon-sm";
}) {
  return (
    <Button
      type={type ?? "button"}
      data-size={size}
      variant={variant ?? "ghost"}
      size={`input-${size}`}
      {...props}
    />
  );
}

export { InputGroupButton };

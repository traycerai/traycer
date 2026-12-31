import { use, type ComponentProps, type ReactNode } from "react";
import { RowOffContext } from "@/components/layout-editor/inspector/layout-form-host";
import { cn } from "@/lib/utils";

/**
 * A group of a row's controls, off with the row. The four utilities undo the
 * UA's own fieldset box, which Tailwind's preflight does not reset.
 */
export function RowFieldset(
  props: ComponentProps<"fieldset"> & { readonly disabled: boolean },
): ReactNode {
  const { className, ...rest } = props;
  const off = use(RowOffContext) || props.disabled;
  return (
    <RowOffContext value={off}>
      <fieldset
        className={cn("m-0 min-w-0 border-0 p-0", className)}
        {...rest}
      />
    </RowOffContext>
  );
}

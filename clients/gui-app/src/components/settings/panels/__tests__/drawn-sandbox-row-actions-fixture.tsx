import { useState, type ComponentProps, type ReactNode } from "react";
import { SandboxRowActions } from "@/components/settings/panels/sandbox-row-actions";
import { createSandboxRowFactsStore } from "@/stores/sandboxes/sandbox-row-facts-store";

/** A row's actions with no list around them: drawn as they come, no read failed. */
export function DrawnSandboxRowActions(
  props: Omit<
    ComponentProps<typeof SandboxRowActions>,
    "facts" | "listFailed" | "children"
  >,
): ReactNode {
  const [facts] = useState(createSandboxRowFactsStore);
  return (
    <SandboxRowActions {...props} facts={facts} listFailed={false}>
      {(controls) => controls}
    </SandboxRowActions>
  );
}

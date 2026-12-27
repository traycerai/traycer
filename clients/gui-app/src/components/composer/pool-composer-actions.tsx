import type { ReactNode } from "react";
import {
  ComputerNeededActions,
  type ComposerSandboxPlacement,
} from "@/components/host/computer-needed-actions";

/** A message box's two buttons, placed on its composer's surface. */
export function PoolComposerActions(
  props: ComposerSandboxPlacement & { readonly compact?: boolean },
): ReactNode {
  return (
    <ComputerNeededActions placement={props} compact={props.compact === true} />
  );
}

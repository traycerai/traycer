import { useNetworkBlocked } from "@/hooks/host/use-network-blocked";
import { ConnectComputerAction } from "@/components/host/connect-computer-action";
import type { ReactNode } from "react";
import {
  ComputerNeededActions,
  type ComposerSandboxPlacement,
} from "@/components/host/computer-needed-actions";

/** A message box's two buttons, placed on its composer's surface. */
export function PoolComposerActions(
  props: ComposerSandboxPlacement & {
    readonly compact?: boolean;
    readonly unavailableHostId?: string;
  },
): ReactNode {
  if (
    useNetworkBlocked(
      props.unavailableHostId ?? props.originatingChatHostId ?? null,
    )
  ) {
    return (
      <ConnectComputerAction
        beforeOpen={props.releaseNamedHostOnConnect ?? null}
        size={props.compact ? "sm" : "default"}
      />
    );
  }
  return (
    <ComputerNeededActions placement={props} compact={props.compact === true} />
  );
}

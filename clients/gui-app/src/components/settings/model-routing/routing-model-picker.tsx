import type { ReactElement } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { TierCandidate } from "@traycer/protocol/host/fallback-policy";
import type { HostRpcRegistry } from "@/lib/host";

export interface RoutingModelPickerProps {
  /** The answering computer; null when none is online. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly trigger: ReactElement;
  /** Add and Change offer both tabs; Test a model offers one model only. */
  readonly tabs: "model-and-pattern" | "model-only";
  readonly value: TierCandidate | null;
  /**
   * `"again"` replaces what this same opening already committed: in Add mode
   * a second pick replaces the model the first one added.
   */
  readonly onCommit: (candidate: TierCandidate, commit: PickerCommit) => void;
}

export type PickerCommit = "first" | "again";

export function RoutingModelPicker(props: RoutingModelPickerProps) {
  return props.trigger;
}

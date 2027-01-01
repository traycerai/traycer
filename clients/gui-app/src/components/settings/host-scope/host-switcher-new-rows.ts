import type { SandboxConfigurationCopy } from "@/lib/sandboxes/sandbox-strings";

/** One New sandbox row: a configuration a new sandbox can be staged in. */
export interface HostSwitcherNewRow {
  /** `personal` or the team id. */
  readonly configurationKey: string;
  /** `New Acme sandbox`, or `New Acme sandbox · needs credits`. */
  readonly label: string;
  /** Who pays, in a few words; `null` while nothing can be created. */
  readonly payer: string | null;
  /** Shape · price · whose credits. */
  readonly subLine: string;
  /** The sub-line as labelled facts; empty when it is a status, not terms. */
  readonly terms: readonly (readonly [label: string, value: string])[];
  /** The configuration, for the collapsed group's header and the search. */
  readonly configuration: SandboxConfigurationCopy;
  /** Nothing can be created: the sub-line says why, and a pick stages nothing. */
  readonly disabled: boolean;
}

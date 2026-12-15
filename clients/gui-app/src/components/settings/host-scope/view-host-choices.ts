import {
  hostOptionPickerGroup,
  pickableHostOptions,
} from "./host-option-model";
import type { HostScopeOption } from "./host-scope-model";

/** A retained selection must still be a host that may appear in a view picker. */
export function viewPickerHosts(
  hosts: readonly HostScopeOption[],
  selectedId: string | null,
  listsAgentSandboxes: boolean,
): readonly HostScopeOption[] {
  const visible = hosts.filter(
    (host) => hostOptionPickerGroup(host, true, null) !== "hidden",
  );
  return listsAgentSandboxes
    ? visible
    : pickableHostOptions(visible, selectedId);
}

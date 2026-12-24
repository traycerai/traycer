import {
  hostOptionPickerGroup,
  pickableHostOptions,
} from "./host-option-model";
import type { HostScopeOption } from "./host-scope-model";

/** A retained selection must still be a host that may appear in a view picker. */
export function viewPickerHosts(
  hosts: readonly HostScopeOption[],
  selectedId: string | null,
): readonly HostScopeOption[] {
  return pickableHostOptions(
    hosts.filter((host) => hostOptionPickerGroup(host, true) !== "hidden"),
    selectedId,
  );
}

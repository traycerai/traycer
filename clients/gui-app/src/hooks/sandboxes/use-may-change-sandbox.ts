import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { useCanEditConfiguration } from "@/components/settings/environment/configuration-source";

/**
 * Whether the person may change how a sandbox is set up: one known to be their
 * own in every window, any other (a team's, or one whose owner isn't known yet)
 * as the page's configuration allows. Updating, stopping and destroying one
 * asks nothing here: any member of its team may.
 *
 * `transportReadOnly` ("Personal talks only to Personal") does not lock their
 * own: idle time and Keep go out on the person's own sign-in, restart and
 * rename to the sandbox itself, none through the window's host.
 */
export function useMayChangeSandbox(
  ownerKind: HostScopeSandbox["ownerKind"],
): boolean {
  const canEditConfiguration = useCanEditConfiguration();
  return ownerKind === "user" || canEditConfiguration;
}

import { unreachedMessage } from "@/lib/host/lease-unavailability";
import {
  isListedHostOffline,
  UNNAMED_HOST_LABEL,
  useHostReachability,
} from "@/hooks/agent/use-host-reachability";

/**
 * What an image says while the computer that has it is offline, or null while
 * that isn't known. Only what the app was told about the computer counts,
 * never a wait that ran out. The computer the app itself runs on is never
 * called offline to the person at it.
 */
export function useImageWaitsForComputer(hostId: string): string | null {
  const computer = useHostReachability(hostId);
  if (
    !isListedHostOffline(computer) ||
    computer.basis !== "directory" ||
    computer.hostKind === "local"
  )
    return null;
  const name =
    computer.hostLabel === UNNAMED_HOST_LABEL
      ? "The computer"
      : `"${computer.hostLabel}"`;
  if (computer.unavailability === "unreached")
    return `${unreachedMessage(computer.hostLabel, "short")} This image loads when connected.`;
  return `${name} is offline. This image loads when it's back online.`;
}

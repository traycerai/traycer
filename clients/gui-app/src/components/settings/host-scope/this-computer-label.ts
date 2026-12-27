import type { HostOs } from "@traycer/protocol/host/environment/host-os";

/** The label follows the computer in the row, even on a different viewer. */
export function thisComputerLabel(os: HostOs | null): string {
  return os === "macos" ? "This Mac" : "This computer";
}

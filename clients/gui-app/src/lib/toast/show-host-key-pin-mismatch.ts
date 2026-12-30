import { hostKeyPinMismatchToast } from "@/lib/toast/channels";

/** Says that a computer was refused because its key is not the remembered one. */
export function showHostKeyPinMismatch(hostId: string): void {
  hostKeyPinMismatchToast(hostId).warning(
    `Connection blocked because the key for ${hostId} changed. Open Settings → Hosts to review it.`,
  );
}

import { onTestFinished } from "vitest";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";

/** Drive the same renderer relay as the remote session, without a socket. */
export function blockRelay(hostId: string): void {
  onTestFinished(() => {
    transportEvidenceRelay.reportDialSuccess(
      hostId,
      "restored",
      "remote-relay",
      undefined,
    );
  });
  for (let i = 0; i < 3; i++) {
    transportEvidenceRelay.reportDialRefusal(
      hostId,
      `blocked-${i}`,
      "remote-relay",
      true,
    );
  }
}

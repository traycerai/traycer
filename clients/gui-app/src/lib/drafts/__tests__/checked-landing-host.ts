import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { onTestFinished } from "vitest";

export function checkedLandingHost(hostId: string): string {
  recordNegotiatedHostManifest(hostId, {
    "drafts.list": { major: 2, minor: 2 },
    "drafts.upsert": { major: 2, minor: 1 },
  });
  onTestFinished(() => resetNegotiatedManifests());
  return crypto.randomUUID();
}

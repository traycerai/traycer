import {
  admitTaggedLoopbackOpen,
  CURRENT_PACKAGED_HOST_ADMISSION_FIXTURE,
} from "@traycer-clients/shared/test-fixtures/tagged-host-admission";

export function clientFloorRefusal() {
  const admission = admitTaggedLoopbackOpen(
    CURRENT_PACKAGED_HOST_ADMISSION_FIXTURE,
    { kind: "desktop", compatibilityEpoch: 2, appVersion: "1.5.4" },
    "",
    "host",
  );
  if (
    admission.kind !== "fatal" ||
    admission.details.clientCompatibilityRequirement === undefined
  )
    throw new Error("Expected a client compatibility refusal");
  return {
    ...admission.details,
    clientCompatibilityRequirement:
      admission.details.clientCompatibilityRequirement,
  };
}

import type { CourierDocumentChange } from "@/components/courier/courier-documents";
import type { ArtifactSegmentChange } from "@/stores/composer/chat-store";

export function courierDocumentChange(input: {
  readonly artifactId: string;
  readonly artifactKind: CourierDocumentChange["artifactKind"];
  readonly title: string | null;
  readonly change: CourierDocumentChange["change"];
  readonly changes: number;
  readonly changedAt: number;
  readonly diff: ArtifactSegmentChange | null;
}): CourierDocumentChange {
  return { ...input };
}

export function courierDocumentScene(
  base: number,
): ReadonlyArray<CourierDocumentChange> {
  return [
    courierDocumentChange({
      artifactId: "db1",
      artifactKind: "ticket",
      title: "DB1",
      change: "edited",
      changes: 1,
      changedAt: base + 1,
      diff: null,
    }),
    courierDocumentChange({
      artifactId: "db4",
      artifactKind: "ticket",
      title: "DB4",
      change: "edited",
      changes: 1,
      changedAt: base + 4,
      diff: null,
    }),
    courierDocumentChange({
      artifactId: "db5",
      artifactKind: "ticket",
      title: "DB5",
      change: "edited",
      changes: 3,
      changedAt: base + 9,
      diff: null,
    }),
    courierDocumentChange({
      artifactId: "cloud",
      artifactKind: "ticket",
      title: "Cloud",
      change: "created",
      changes: 1,
      changedAt: base + 6,
      diff: null,
    }),
    courierDocumentChange({
      artifactId: "db3",
      artifactKind: "ticket",
      title: "DB3",
      change: "edited",
      changes: 1,
      changedAt: base + 7,
      diff: null,
    }),
  ];
}

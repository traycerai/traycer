import { useEffect, type ReactNode } from "react";
import { SecretGrantRequestCard } from "@/components/notifications/secret-grant-request-card";
import { noteSecretRequestActionSurfaceMounted } from "@/stores/notifications/secret-grant-requests-store";
import type { SecretsNotificationDetail } from "@/lib/notifications/secrets-notification-detail";
import type { SecretGrantRequestCardOrigin } from "@/lib/sandboxes/secret-request-view-model";

type GrantRequestDetail = Extract<
  SecretsNotificationDetail,
  { kind: "grant-request" }
>;

export function SecretGrantRequestNotificationControls(props: {
  readonly detail: GrantRequestDetail;
  readonly resolved: boolean;
  readonly createdAt?: number | null;
  readonly origin?: SecretGrantRequestCardOrigin;
}): ReactNode {
  useEffect(() => noteSecretRequestActionSurfaceMounted(), []);
  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <SecretGrantRequestCard
        detail={props.detail}
        resolved={props.resolved}
        origin={props.origin}
        createdAt={props.createdAt}
      />
    </div>
  );
}

import type { ReactNode } from "react";
import type { ProviderMcpServerStatus } from "@traycer/protocol/host/provider-native-schemas";
import { Button } from "@/components/ui/button";

export function ToolsUnavailableState(props: {
  readonly message: string;
  readonly status: ProviderMcpServerStatus;
  readonly onLogin: (() => void) | null;
  readonly onRefresh: (() => void) | null;
  readonly pending: boolean;
}): ReactNode {
  const { message, status, onLogin, onRefresh, pending } = props;
  const showRetry =
    onRefresh !== null &&
    (status === "error" ||
      status === "disconnected" ||
      status === "config_only");
  return (
    <div className="flex flex-col items-start gap-2 py-2">
      <p className="text-ui-xs text-muted-foreground">{message}</p>
      <div className="flex gap-2">
        {status === "needs_auth" && onLogin !== null ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={onLogin}
          >
            Sign in
          </Button>
        ) : null}
        {showRetry ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={onRefresh}
          >
            Retry
          </Button>
        ) : null}
      </div>
    </div>
  );
}

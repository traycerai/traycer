import type { ReactNode } from "react";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import { Button } from "@/components/ui/button";
import { redactLogText } from "@/lib/logger";

function toolsUnavailableMessage(server: ProviderMcpServer): string {
  if (server.discoveryPending || server.status === "connecting")
    return "Connecting…";
  let message = "Tools are unavailable until this server is connected.";
  if (
    server.configOnly &&
    server.status === "needs_auth" &&
    server.statusDetail !== null
  ) {
    message = redactLogText(server.statusDetail);
  } else if (server.status === "config_only") {
    message = "Traycer hasn't checked this server yet.";
  } else if (server.configOnly) {
    message =
      "This server signs in with OAuth, so Traycer can't check it. Manage it in the provider's own settings, or sign in if available.";
  } else if (server.stdioDegraded) {
    message =
      "Stdio is degraded for this provider — config is editable, but live tools are unavailable in-session.";
  } else if (server.status === "needs_auth") {
    message = "Sign in to discover tools for this server.";
  } else if (server.status === "error" || server.status === "disconnected") {
    message =
      server.statusDetail !== null
        ? redactLogText(server.statusDetail)
        : "Connection failed. Retry to discover tools.";
  } else if (!server.enabled) {
    message = "Enable this server to discover tools.";
  }

  return message;
}

export function ToolsUnavailableState(props: {
  readonly server: ProviderMcpServer;
  readonly onLogin: (() => void) | null;
  readonly onRefresh: (() => void) | null;
  readonly pending: boolean;
}): ReactNode {
  const { server, onLogin, onRefresh, pending } = props;
  const message = toolsUnavailableMessage(server);

  const showRetry =
    onRefresh !== null &&
    !server.discoveryPending &&
    (server.status === "error" ||
      server.status === "disconnected" ||
      server.status === "config_only");

  return (
    <div className="flex flex-col items-start gap-2 py-2">
      <p className="text-ui-xs text-muted-foreground">{message}</p>
      <div className="flex gap-2">
        {server.status === "needs_auth" && onLogin !== null ? (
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

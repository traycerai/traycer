import type { ReactNode } from "react";
import { Terminal } from "lucide-react";
import { toast } from "sonner";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import type { WebhookActions } from "@/components/task-bots/bot-triggers/webhook/webhook-actions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";

/** Null where nobody could send it: no address, or a secret only the tool has. */
function exampleRequest(webhook: ConnectorWebhook): string | null {
  const { address, keyKind } = webhook;
  if (address === null || keyKind === "tool") return null;
  return [
    `curl -X POST '${address}'`,
    ...(keyKind === "key" ? ["-H 'Authorization: Bearer YOUR_KEY'"] : []),
    "-H 'Content-Type: application/json'",
    `-d '{"text": "Build failed"}'`,
  ].join(" \\\n  ");
}

/** A request to paste in a terminal. The key stays a placeholder in it. */
export function WebhookCopyExampleItem(props: {
  readonly webhook: ConnectorWebhook;
  readonly actions: WebhookActions;
}): ReactNode {
  const { webhook, actions } = props;
  const clipboard = useClipboardCopy({
    resetMs: 0,
    onSuccess: () => toast.success("Example request copied"),
    onError: () => actions.copyFailed(false),
  });
  const example = exampleRequest(webhook);
  if (example === null) return null;
  return (
    <DropdownMenuItem onSelect={() => clipboard.copy(example)}>
      <Terminal aria-hidden />
      Copy example request
    </DropdownMenuItem>
  );
}

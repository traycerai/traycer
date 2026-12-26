import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import { Button } from "@/components/ui/button";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";

export function RowButton(props: {
  /** The one thing to do next. */
  readonly primary: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const phone = useBotEditorSheet();
  return (
    <Button
      type="button"
      variant={props.primary ? "default" : "outline"}
      size={phone ? "touch" : "sm"}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </Button>
  );
}

/** Copies the text to send to an administrator. */
export function CopyRequestButton(props: {
  readonly text: string;
  readonly label: string;
}): ReactNode {
  const { copied, copy } = useClipboardCopy({
    resetMs: 2000,
    onSuccess: null,
    onError: null,
  });
  return (
    <RowButton
      primary={false}
      disabled={false}
      onClick={() => copy(props.text)}
    >
      {copied ? <Check aria-hidden /> : null}
      {copied ? CONNECTOR_LIST_COPY.copied : props.label}
    </RowButton>
  );
}

import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";

/** Copies what a person sends to the admin who has to approve. */
export function CopyRequestButton(props: {
  readonly text: string;
  readonly next: boolean;
  readonly size: "touch" | "sm" | "default";
}): ReactNode {
  const { copied, copy } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: null,
  });
  return (
    <Button
      type="button"
      variant={!copied && props.next ? "default" : "outline"}
      size={props.size}
      onClick={() => copy(props.text)}
    >
      {copied ? <Check aria-hidden /> : null}
      {copied ? "Copied" : "Copy request"}
    </Button>
  );
}

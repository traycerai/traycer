import { CheckIcon, LinkIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";

const toastCopyFailed = (): void => {
  toast.error("Couldn't copy the link.");
};

export function CopyShareLinkButton(props: {
  readonly url: string;
  readonly label: string;
  /** Whether the link may be about to change, which a copy of it can't follow. */
  readonly disabled: boolean;
}) {
  const { url, label, disabled } = props;
  const { copied, copy } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: toastCopyFailed,
  });
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={disabled}
      onClick={() => copy(url)}
    >
      {copied && !disabled ? <CheckIcon /> : <LinkIcon />}
      {copied && !disabled ? "Copied" : label}
    </Button>
  );
}

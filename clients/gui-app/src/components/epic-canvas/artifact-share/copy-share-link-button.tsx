import { CheckIcon, LinkIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";

const toastCopyFailed = (): void => {
  toast.error("Couldn't copy the link.");
};

export function CopyShareLinkButton(props: { readonly url: string }) {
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
      onClick={() => copy(props.url)}
    >
      {copied ? <CheckIcon /> : <LinkIcon />}
      {copied ? "Copied" : "Copy link"}
    </Button>
  );
}

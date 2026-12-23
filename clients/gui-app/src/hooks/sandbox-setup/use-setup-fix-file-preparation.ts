import { useCallback } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  useDraftsPutFileBlob,
  usePutFileBlob,
} from "@/hooks/drafts/use-drafts-put-file-blob-mutation";
import type { FileAttachmentUploadTarget } from "@/lib/composer/file-attachment-upload";
import { useHostBinding } from "@/lib/host";
import {
  prepareSetupFixFile,
  type SandboxSetupFixFile,
} from "@/lib/sandboxes/sandbox-setup-fix-file";

export type PrepareSetupFixFile = (
  source: SandboxSetupFixFile,
  content: JsonContent,
  target: FileAttachmentUploadTarget,
  stillCurrent: () => boolean,
) => Promise<void>;

export function useSetupFixFilePreparation(): PrepareSetupFixFile {
  const auth = useHostBinding()?.auth ?? null;
  const put = usePutFileBlob(useDraftsPutFileBlob());
  return useCallback<PrepareSetupFixFile>(
    (source, content, target, stillCurrent) =>
      prepareSetupFixFile({ source, content, target, stillCurrent, auth, put }),
    [auth, put],
  );
}

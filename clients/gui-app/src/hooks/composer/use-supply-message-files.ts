import { useCallback } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  useDraftsPutFileBlob,
  usePutFileBlob,
} from "@/hooks/drafts/use-drafts-put-file-blob-mutation";
import type { WritePress } from "@/hooks/use-write-press";
import type { HostOwnerRead } from "@/lib/host/host-owner";
import {
  readDeviceFile,
  supplyMessageFiles,
  type MessageFilesOutcome,
  type MessageFilesTarget,
  type ReadHeldFile,
} from "@/lib/composer/message-files";

export interface SupplyFilesInput {
  readonly content: JsonContent;
  /** `null` while the computer has no connection. */
  readonly target: MessageFilesTarget | null;
  readonly press: WritePress;
  /** Ends the step with the surface that sends; `null` where none can go away. */
  readonly signal: AbortSignal | null;
  /** Read before the device's own store; `null` where the surface keeps none. */
  readonly readKept: ReadHeldFile | null;
}

export type SupplyFiles = (
  input: SupplyFilesInput,
) => Promise<MessageFilesOutcome>;

/** {@link SupplyFiles} for the messages of one chat, on its own computer. */
export type ChatFilesSupply = (
  content: JsonContent,
  press: WritePress,
  hostOwner: HostOwnerRead | null,
) => Promise<MessageFilesOutcome>;

/** The step every message takes before it goes out (`supplyMessageFiles`). */
export function useSupplyMessageFiles(): SupplyFiles {
  const put = usePutFileBlob(useDraftsPutFileBlob());
  return useCallback<SupplyFiles>(
    ({ content, target, press, signal, readKept }) =>
      supplyMessageFiles({
        content,
        target,
        press,
        signal,
        put,
        readHeld: async (hash) =>
          (readKept === null ? undefined : await readKept(hash)) ??
          readDeviceFile(hash),
      }),
    [put],
  );
}

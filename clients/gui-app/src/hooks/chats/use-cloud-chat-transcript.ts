import { useMemo } from "react";
import {
  type UseCloudChatReadArgs,
  useCloudChatHasCloudAuthorization,
  useCloudChatPayloadList,
  useCloudChatRead,
} from "@/hooks/chats/use-cloud-chat-queries";
import {
  composeCloudChatTranscriptState,
  type CloudChatTranscriptState,
} from "@/lib/chats/cloud-chat-transcript-state";

/**
 * Read + payload list + presentation + display, composed once.
 *
 * Keep composition order in the pure `composeCloudChatTranscriptState`
 * so it can be tested without a renderer.
 */
export function useCloudChatTranscript(
  args: UseCloudChatReadArgs,
): CloudChatTranscriptState {
  // Both take the record head: the read keys on it, the list re-asks on its
  // edge, so a new publication moves the two together.
  const read = useCloudChatRead(args);
  const payloads = useCloudChatPayloadList(args);
  // Neither query result establishes the session's cloud authorization.
  const cloudAuthorized = useCloudChatHasCloudAuthorization();

  const readData = read.data;
  const readError = read.error;
  const payloadsOutcome = payloads.data?.outcome;
  // Settled, not successful: a FAILED payload list is a settled answer too.
  const payloadsSettled = payloads.isSuccess || payloads.isError;

  return useMemo(() => {
    const composed = composeCloudChatTranscriptState({
      read: readData,
      readError,
      payloadsOutcome,
      payloadsSettled,
    });
    // ONLY in place of `loading`, which is what makes this honest rather than
    // a blanket gate: a withheld read that still has cached data composes to
    // `ready` (or `refused`, or `failed`) off that data, and none of those is
    // improved by being told the session is unverified. The one state the
    // withholding actually produces is a `loading` that can never settle,
    // because neither query will ever dispatch.
    if (composed.kind === "loading" && !cloudAuthorized) {
      return { kind: "unauthorized" };
    }
    return composed;
  }, [readData, readError, payloadsOutcome, payloadsSettled, cloudAuthorized]);
}

export type { CloudChatTranscriptState } from "@/lib/chats/cloud-chat-transcript-state";

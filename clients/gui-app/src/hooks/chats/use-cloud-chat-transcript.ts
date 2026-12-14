import type {
  OpenViewRead,
  OpenViewMaterial,
} from "@traycer/protocol/host/open-view";
import type { PublishedChatTileRef } from "@/stores/epics/canvas/types";
import {
  convertPublishedChat,
  type PublishedChatConversion,
} from "@/lib/chats/published-chat-session";
import { useMemo } from "react";
import {
  readPublishedChatMaterial,
  type UseCloudChatReadArgs,
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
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
 * The composition ORDER is the whole reason this exists rather than four calls
 * at a call site, and the rule it enforces lives in
 * `composeCloudChatTranscriptState` as a pure function so it can be asserted
 * without a renderer. This hook is only the wiring: two queries in, one state
 * out.
 */
export function useCloudChatTranscript(
  args: UseCloudChatReadArgs,
): CloudChatTranscriptState {
  // Both take the record head: the read keys on it, the list re-asks on its
  // edge, so a new publication moves the two together.
  const read = useCloudChatRead(args);
  const payloads = useCloudChatPayloadList(args);
  // Read here rather than inside `composeCloudChatTranscriptState`: that
  // function is pure over the two query results and is asserted without a
  // renderer, and "may this session spend a cloud capability" is not a
  // property of either result. The hook is the wiring, so the wiring answers
  // it - the same split the file's doc already describes.
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const viewer = useCloudChatViewerId();

  // Disabled observers can still hold a successful result from an older grant.
  const enabled =
    args.enabled &&
    viewer.length > 0 &&
    args.client !== null &&
    args.identity !== null &&
    cloudAuthorized;
  const readData = enabled ? read.data : undefined;
  const readError = enabled ? read.error : null;
  const payloadsOutcome = enabled ? payloads.data?.outcome : undefined;
  // Settled, not successful: a FAILED payload list is a settled answer too.
  const payloadsSettled = enabled && (payloads.isSuccess || payloads.isError);

  return useMemo(() => {
    const composed = composeCloudChatTranscriptState({
      read: readData,
      readError,
      payloadsOutcome,
      payloadsSettled,
    });
    if (composed.kind === "loading" && !cloudAuthorized) {
      return { kind: "unauthorized" };
    }
    return composed;
  }, [readData, readError, payloadsOutcome, payloadsSettled, cloudAuthorized]);
}

export type { CloudChatTranscriptState } from "@/lib/chats/cloud-chat-transcript-state";

/** Kept offscreen until the source confirms this precise read. */
export class StagedPublishedChat {
  private constructor(
    readonly read: OpenViewRead,
    readonly state: Extract<CloudChatTranscriptState, { kind: "ready" }>,
    readonly conversion: PublishedChatConversion,
  ) {}

  static async stage(
    node: PublishedChatTileRef,
    read: OpenViewRead,
    material: OpenViewMaterial,
    signal: AbortSignal,
  ): Promise<StagedPublishedChat | null> {
    const verified = await readPublishedChatMaterial(
      node,
      read,
      material,
      signal,
    );
    if (verified === null || signal.aborted) return null;
    const state = composeCloudChatTranscriptState({
      ...verified,
      readError: null,
      payloadsSettled: true,
    });
    if (state.kind !== "ready") return null;
    const conversion = convertPublishedChat(state.presented);
    const empty =
      conversion.messages.length === 0 && conversion.events.length === 0;
    // A future block gets the ordinary placeholder and fidelity notice.
    // Dropping an entire message or event cannot acknowledge a complete copy.
    if (
      empty !== read.cut.empty ||
      conversion.messages.length !== state.presented.messages.length ||
      conversion.events.length !== state.presented.events.length
    )
      return null;
    return new StagedPublishedChat(read, state, conversion);
  }
}

import {
  chatTitleSearchMatchesRequest,
  chatTitleSearchRankOf,
  compareChatTitleSearchRanks,
  type ChatTitleSearchHit,
  type ChatTitleSearchRank,
  type ChatTitleSearchRequest,
  type ChatTitleSearchResponse,
} from "@traycer/protocol/host/epic/chat-title-search";

export interface ChatTitlePage {
  readonly hits: readonly ChatTitleSearchHit[];
  readonly after: ChatTitleSearchRank | null;
}

export async function readChatTitlePage(args: {
  readonly request: Omit<ChatTitleSearchRequest, "scan">;
  readonly signal: AbortSignal;
  readonly send: (
    request: ChatTitleSearchRequest,
  ) => Promise<ChatTitleSearchResponse>;
}): Promise<ChatTitlePage> {
  const { request, signal, send } = args;
  const read = async (
    input: ChatTitleSearchRequest,
  ): Promise<ChatTitleSearchResponse> => {
    signal.throwIfAborted();
    const answer = await send(input);
    signal.throwIfAborted();
    return answer;
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    let input: ChatTitleSearchRequest = { ...request, scan: null };
    let answer = await read(input);
    let ranked: ChatTitleSearchHit[] = [];
    const continuations = new Set<string>();
    while (
      answer.kind === "chunk" &&
      chatTitleSearchMatchesRequest(input, answer)
    ) {
      const byId = new Map(ranked.map((hit) => [hit.chatId, hit]));
      for (const hit of answer.hits) {
        const previous = byId.get(hit.chatId);
        if (
          previous === undefined ||
          compareChatTitleSearchRanks(hit, previous) < 0
        )
          byId.set(hit.chatId, hit);
      }
      ranked = [...byId.values()]
        .sort(compareChatTitleSearchRanks)
        .slice(0, request.limit + 1);

      const scan = answer.nextScan;
      if (scan === null) {
        const hits = ranked.slice(0, request.limit);
        const last = hits.at(-1);
        return {
          hits,
          after:
            last !== undefined && ranked.length > request.limit
              ? chatTitleSearchRankOf(last)
              : null,
        };
      }
      if (continuations.has(scan)) break;
      continuations.add(scan);
      input = { ...request, scan };
      answer = await read(input);
    }
  }
  throw new Error("Chat title search could not settle.");
}

import {
  EPIC_NODE_LABELS,
  isMarkdownArtifactKind,
} from "@/lib/artifacts/node-display";
import { useEffect, useState } from "react";
import { call, type Remote } from "../../../../live/directory/rpc";
import type { Kind } from "../useArtifact";

const DEBOUNCE_MS = 200;
const LIMIT = 50;

export interface Matches {
  readonly ids: readonly string[];
  /** More matched than the computer sends. */
  readonly truncated: boolean;
}

export type ArtifactSearch =
  | { readonly status: "off" | "loading" | "unsupported" | "syncing" }
  | { readonly status: "failed"; readonly retry: () => void }
  | {
      readonly status: "ready";
      readonly matches: Matches;
      /** Says which of the chosen kinds an older computer searched. */
      readonly notice: string | null;
    };

const names = new Intl.ListFormat("en", { type: "conjunction" });

/** The first release searched the markdown kinds only. */
function searchedKinds(
  remote: Remote,
  kinds: readonly Kind[],
): readonly Kind[] {
  const served = remote.unaryVersion("epic.searchArtifacts");
  return served?.major === 1 && served.minor === 0
    ? kinds.filter(isMarkdownArtifactKind)
    : kinds;
}

interface Answer {
  readonly scope: string;
  readonly query: string;
  /** `null` while the computer has not copied the artifacts yet. */
  readonly result: Matches | "syncing" | "failed";
}

/**
 * The artifacts whose title, path or text match. Matches for the words before
 * stay until the next ones arrive.
 */
export function useArtifactSearch(
  remote: Remote | null,
  epicId: string,
  text: string,
  kinds: readonly Kind[],
): ArtifactSearch {
  const typed = text.trim();
  const [query, setQuery] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (typed === query) return;
    const timer = setTimeout(() => setQuery(typed), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, typed]);

  const wanted = remote === null ? kinds : searchedKinds(remote, kinds);
  const scope = wanted.join(" ");
  const supported =
    remote !== null &&
    remote.unaryVersion("epic.searchArtifacts") !== null &&
    (kinds.length === 0 || wanted.length > 0);
  const active = typed !== "" && query !== "";
  useEffect(() => {
    if (!active || !supported) return;
    const request = new AbortController();
    const settle = (result: Answer["result"]): void => {
      if (!request.signal.aborted) setAnswer({ scope, query, result });
    };
    call(
      remote,
      "epic.searchArtifacts",
      {
        epicId,
        query,
        fields: { title: true, path: true, body: true },
        filters: {
          kinds: scope === "" ? null : wanted.slice(),
          statuses: null,
          subtreePath: null,
        },
        limit: LIMIT,
      },
      request.signal,
    ).then(
      ({ outcome, results, truncated }) =>
        settle(
          outcome === "mirror-unavailable"
            ? "syncing"
            : { ids: results.map((hit) => hit.artifactId), truncated },
        ),
      () => settle("failed"),
    );
    return () => request.abort();
    // `scope` stands for `wanted`, which is a new array each render.
  }, [active, attempt, epicId, query, remote, scope, supported]);

  if (typed === "") return { status: "off" };
  if (remote === null) return { status: "loading" };
  if (!supported) return { status: "unsupported" };
  if (answer === null || answer.scope !== scope) return { status: "loading" };
  const { result } = answer;
  if (result === "syncing") return { status: "syncing" };
  if (result === "failed")
    return answer.query === query
      ? {
          status: "failed",
          retry: () => {
            setAnswer(null);
            setAttempt((count) => count + 1);
          },
        }
      : { status: "loading" };
  return {
    status: "ready",
    matches: result,
    notice:
      wanted.length < kinds.length
        ? `Searching only ${names.format(wanted.map((kind) => EPIC_NODE_LABELS[kind]))} on this computer.`
        : null,
  };
}

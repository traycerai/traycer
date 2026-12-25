import {
  prSubscribeDetailServerFrameSchema,
  prSubscribeListForEpicServerFrameSchema,
  type PrSubscribeDetailServerFrame,
  type PrSubscribeListForEpicServerFrame,
} from "@traycer/protocol/host/pr-schemas";
import {
  isMethodIncompatibleClose,
  type IStreamSession,
  type StreamFrameEnvelope,
} from "@traycer/protocol/host-transport/stream-session";
import { useState } from "react";
import type { TaskRef } from "../../shell/navigator";
import { closeMessage, useConnection, type Connection } from "../files/live";
import { Recent } from "../files/load";
import { labStress } from "../lab-stress";
import type { Live } from "../read";
import { sampleDetail, samplePullRequest } from "../sample-pr";
import { stressDetail, stressList } from "./sample-cases";

type DataFrame<Frame extends { readonly kind: string }> = Exclude<
  Frame,
  { readonly kind: "error" }
>;
export type PrList = DataFrame<PrSubscribeListForEpicServerFrame>;
export type PrDetail = DataFrame<PrSubscribeDetailServerFrame>;

/** Names one pull request on GitHub. */
export interface PrAddress {
  readonly githubHost: string;
  readonly owner: string;
  readonly repo: string;
  readonly prNumber: number;
}

interface Feed<T> {
  readonly data: T | null;
  readonly error: string | null;
  /** The computer runs a Traycer that can't answer this. */
  readonly unsupported: boolean;
  readonly refreshing: boolean;
}
interface FeedConnection extends Connection {
  /** False once the stream has ended, when only a new one can answer. */
  refresh(): boolean;
}
export interface PrFeed<T> extends Feed<T> {
  readonly refresh: () => void;
}

const REFRESH_LIMIT_MS = 10_000;

function openFeed<
  Frame extends
    | { readonly kind: "snapshot" | "updated" }
    | {
        readonly kind: "error";
        readonly message: string;
        readonly isFatal: boolean;
      },
>(
  session: IStreamSession,
  parse: (envelope: StreamFrameEnvelope) => Frame | undefined,
  held: DataFrame<Frame> | null,
  emit: (feed: Feed<DataFrame<Frame>>) => void,
): FeedConnection {
  let feed: Feed<DataFrame<Frame>> = {
    data: held,
    error: null,
    unsupported: false,
    refreshing: false,
  };
  let ended = false;
  let limit: ReturnType<typeof setTimeout> | undefined;
  function update(patch: Partial<Feed<DataFrame<Frame>>>) {
    feed = { ...feed, ...patch };
    emit(feed);
  }
  function answer(patch: Partial<Feed<DataFrame<Frame>>>) {
    clearTimeout(limit);
    update({ ...patch, refreshing: false });
  }
  function isData(frame: Frame): frame is DataFrame<Frame> {
    return frame.kind !== "error";
  }
  session.onServerFrame((envelope) => {
    if (ended) return;
    const frame = parse(envelope);
    if (frame === undefined) return;
    if (isData(frame)) {
      answer({ data: frame, error: null });
      return;
    }
    if (frame.kind !== "error") return;
    if (frame.isFatal) {
      ended = true;
      session.close();
    }
    answer({ error: frame.message });
  });
  session.onStatusChange((state, reason) => {
    if (ended || state !== "closed") return;
    const error = closeMessage(reason, "Pull request updates");
    if (error === null) return;
    ended = true;
    answer({ error, unsupported: isMethodIncompatibleClose(reason) });
  });
  return {
    refresh() {
      if (ended) return false;
      if (feed.refreshing) return true;
      update({ refreshing: true });
      limit = setTimeout(() => update({ refreshing: false }), REFRESH_LIMIT_MS);
      session.sendClientFrame(
        { kind: "refresh", hasBinaryPayload: false },
        null,
      );
      return true;
    },
    close() {
      ended = true;
      clearTimeout(limit);
      session.close();
    },
  };
}

function useFeed<T>({
  remote,
  subject,
  recent,
  open,
  sample,
}: {
  remote: Live | null;
  subject: string;
  recent: Recent<T>;
  open: (
    remote: Live,
    held: T | null,
    emit: (feed: Feed<T>) => void,
  ) => FeedConnection;
  sample: () => T;
}): PrFeed<T> {
  const key = JSON.stringify([remote?.userId, remote?.hostId, subject]);
  const [example] = useState(() => (remote ? null : sample()));
  const { value, connection, reconnect } = useConnection<
    Feed<T>,
    FeedConnection
  >({
    remote,
    subject: key,
    initial: {
      data: remote ? (recent.get(key) ?? null) : example,
      error: null,
      unsupported: false,
      refreshing: false,
    },
    open: (source, emit) =>
      open(source, recent.get(key) ?? null, (feed) => {
        if (feed.data !== null) recent.set(key, feed.data);
        emit(feed);
      }),
  });
  return {
    ...value,
    refresh: () => {
      if (!connection?.refresh()) reconnect();
    },
  };
}

const recentLists = new Recent<PrList>(6);
const recentDetails = new Recent<PrDetail>(12);

/** The pull requests of a task, live while the screen is in front. */
export function usePrList(remote: Live | null, task: TaskRef): PrFeed<PrList> {
  return useFeed({
    remote,
    subject: task.id,
    recent: recentLists,
    open: (source, held, emit) =>
      openFeed<PrSubscribeListForEpicServerFrame>(
        source.streamClient.subscribe("pr.subscribeListForEpic", {
          epicId: task.id,
          mode: "foreground",
        }),
        (envelope) =>
          prSubscribeListForEpicServerFrameSchema.safeParse(envelope).data,
        held,
        emit,
      ),
    sample: () =>
      labStress
        ? stressList(task.title)
        : {
            kind: "snapshot",
            hasBinaryPayload: false,
            sourceStatus: "ok",
            notice: null,
            items: [samplePullRequest(task.title)],
          },
  });
}

/** One pull request, live while the screen is in front. */
export function usePrDetail(
  remote: Live | null,
  task: TaskRef,
  { githubHost, owner, repo, prNumber }: PrAddress,
): PrFeed<PrDetail> {
  return useFeed({
    remote,
    subject: JSON.stringify([task.id, githubHost, owner, repo, prNumber]),
    recent: recentDetails,
    open: (source, held, emit) =>
      openFeed<PrSubscribeDetailServerFrame>(
        source.streamClient.subscribe("pr.subscribeDetail", {
          epicId: task.id,
          githubHost,
          owner,
          repo,
          prNumber,
        }),
        (envelope) =>
          prSubscribeDetailServerFrameSchema.safeParse(envelope).data,
        held,
        emit,
      ),
    sample: () =>
      labStress ? stressDetail(task.title, prNumber) : sampleDetail(task.title),
  });
}

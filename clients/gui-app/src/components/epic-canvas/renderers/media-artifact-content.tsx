import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import {
  use,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type SyntheticEvent,
} from "react";
import {
  notePictureInPictureEntered,
  PICTURE_IN_PICTURE_SETTLE_MS,
} from "@/lib/picture-in-picture-return";
import type { EpicReadArtifactObjectResponse } from "@traycer/protocol/host/epic/artifact-objects";
import type { EpicIndexLocalObjectRef } from "@traycer/protocol/host/epic/index-subscribe";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostQueryWithResponseMap } from "@/hooks/host/use-host-query";
import {
  guardedObjectQuery,
  answeredObjectResponse,
  objectAccess,
  type ArtifactObjectGuard,
} from "@/lib/sandbox/artifact-serving/artifact-object-guard";
import {
  ArtifactServer,
  type ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving/artifact-server";
import { mountArtifact } from "@/lib/sandbox/artifact-serving/mount-registry";
import { buildArtifactAddress } from "@/lib/sandbox/artifact-serving/artifact-address";
import { restoreDefaultAudioSession } from "@/lib/audio-session";
import { Button } from "@/components/ui/button";
import { TileMinimapContext } from "@/components/epic-canvas/tile-minimap/tile-minimap-context";
import { setTileVideoFloating } from "@/stores/epics/canvas/floating-video-tiles-store";
import { ReturnToVideoTileContext } from "./return-to-video-tile-context";

type MediaKind = "audio" | "video";
type MediaObject = Pick<
  EpicIndexLocalObjectRef,
  "sha256" | "byteLength" | "mediaType" | "status"
>;

export function MediaArtifactContent(props: {
  readonly epicId: string;
  readonly hostId: string;
  readonly object: MediaObject;
  readonly kind: MediaKind;
  readonly readSpan: ArtifactReadSpan;
  /**
   * What `readSpan` and the media's own address requests are held to, `null`
   * for the tile's own host. An address got under another scope is not
   * reused.
   */
  readonly guard: ArtifactObjectGuard | null;
}) {
  const runnerHost = useRunnerHostOrNull();
  const native = runnerHost?.sandboxArtifacts ?? null;
  // A worker answers only the pages on its own site, never this one's player.
  const bridge = native?.workerServing === null ? native : null;
  const source = useMediaSource(props, bridge !== null);
  if (source === null)
    return objectAccess(props.guard, props.object.sha256) === "refused" ? (
      <MediaUnavailable />
    ) : (
      <MediaStatus loading />
    );
  return source === "host" && runnerHost !== null && bridge !== null ? (
    <NativeMediaContent {...props} runnerHost={runnerHost} />
  ) : (
    <CloudMediaContent {...props} />
  );
}

type MediaSource = "host" | "cloud";

const PROBE_DEADLINE_MS = 1_000;

/**
 * Where this viewing takes its bytes from, settled once so an object that
 * publishes while it plays keeps its mount.
 *
 * A published object's bytes live in the cloud, and every host mirrors them
 * to its own disk in the background. The player should never wait on that
 * mirror, and never route bytes through a machine whose disk is not the
 * viewer's: relaying spans through another host hands the player base64
 * unary replies under the 30 s remote deadline, which is how a 5 MB recording
 * became unplayable on a bad link. So another machine's host answers with
 * its cloud URL, and this machine's host is asked for one byte: the byte
 * means the file is on its disk and plays from there for free; any other
 * answer, a failed probe, or no answer within {@link PROBE_DEADLINE_MS}
 * means it plays from the cloud this time while the host finishes fetching
 * it for the next. The deadline matters because a host asked for a sha it
 * does not hold starts the fetch and holds the reply up to 3 s before saying
 * so. An unpublished object exists only on its host.
 */
function useMediaSource(
  props: {
    readonly epicId: string;
    readonly hostId: string;
    readonly object: MediaObject;
    readonly guard: ArtifactObjectGuard | null;
  },
  hasBridge: boolean,
): MediaSource | null {
  // `null` until the binding resolves, which is not yet "another machine".
  const localHostId = useReactiveLocalHostId();
  const isLocalHost = localHostId !== null && props.hostId === localHostId;
  const [source, setSource] = useState<MediaSource | null>(() => {
    if (!hasBridge) return "cloud";
    if (props.object.status !== "published") return "host";
    return localHostId !== null && !isLocalHost ? "cloud" : null;
  });
  const { guard } = props;
  const { sha256 } = props.object;
  const hostClient = useHostClientForHostId(props.hostId);
  // Under a guard, a probe is sent only on an answer naming the object, and
  // while none does the choice waits rather than falling to the cloud.
  const mayProbe = objectAccess(guard, sha256) === "send";
  // Each viewing asks afresh: an earlier viewing's cached answer, or its probe
  // still in flight, says nothing about whether the file is on disk now.
  const [probeViewing] = useState(() => crypto.randomUUID());
  const probe = useHostQueryWithResponseMap({
    client: guard?.client ?? hostClient,
    method: "epic.readArtifactObject",
    params: {
      epicId: props.epicId,
      sha256,
      want: { kind: "range", offset: 0, length: 1 },
    },
    cacheKeyIdentity: [probeViewing],
    ...guardedObjectQuery(guard, sha256),
    mapResponse: answeredObjectResponse<EpicReadArtifactObjectResponse>(
      guard,
      sha256,
    ),
    options: {
      enabled: source === null && isLocalHost && mayProbe,
      staleTime: 0,
      // The first answer settles the choice, so the probe is not polled.
      // Unpolled, a failed probe is asked once more, and at once: the host
      // may hold it together with another viewing's identical probe, sent
      // only if that viewing's answer allows it, and withdraw both unsent.
      // A retry after the deadline would find the choice already made.
      poll: false,
      retryDelay: 0,
    },
  });
  useEffect(() => {
    if (source !== null || !mayProbe) return;
    const timer = setTimeout(() => setSource("cloud"), PROBE_DEADLINE_MS);
    return () => clearTimeout(timer);
  }, [source, mayProbe]);
  // Latched during render from the first answer: a later "bytes" must not
  // move a playing element off the cloud.
  const answer = probe.data?.kind;
  if (source === null) {
    if (localHostId !== null && !isLocalHost) {
      setSource("cloud");
    } else if (
      isLocalHost &&
      (answer !== undefined || (probe.isError && mayProbe))
    ) {
      setSource(answer === "bytes" ? "host" : "cloud");
    }
  }
  return source;
}

function NativeMediaContent(props: {
  readonly object: MediaObject;
  readonly kind: MediaKind;
  readonly readSpan: ArtifactReadSpan;
  readonly runnerHost: IRunnerHost;
}) {
  const { sha256, byteLength, mediaType } = props.object;
  const { readSpan, runnerHost } = props;
  const source = useMemo(
    () => ({ sha256, byteLength, mediaType, readSpan, runnerHost }),
    [sha256, byteLength, mediaType, readSpan, runnerHost],
  );
  const [mounted, setMounted] = useState<{
    readonly source: typeof source;
    readonly url: string | null;
  } | null>(null);
  useEffect(() => {
    const bridge = runnerHost.sandboxArtifacts;
    if (bridge === null) return;
    // A fixed non-document path avoids extension-based HTML composition.
    // Shared block reads live until this mount ends, including download retries.
    const server = new ArtifactServer({
      treePath: "",
      manifest: { files: { media: { sha256, byteLength, mediaType } } },
      readSpan,
      document: {
        policySource: bridge.policySource,
        csp: null,
        theme: {
          appliesToRoot: false,
          colorScheme: "light",
          background: null,
          variables: {},
        },
        nonce: "",
        shortcuts: [],
      },
    });
    const artifactId = `media-${sha256}`;
    const mount = mountArtifact(runnerHost, server, artifactId);
    const url = buildArtifactAddress({
      origin: bridge.artifactOrigin({ artifactId, mountId: mount.mountId }),
      artifactId,
      mountId: mount.mountId,
      treePath: "",
      path: "media",
    });
    let active = true;
    void mount.ready.then(
      () => {
        if (active) setMounted({ source, url });
      },
      () => {
        mount.dispose();
        if (active) setMounted({ source, url: null });
      },
    );
    return () => {
      active = false;
      mount.dispose();
    };
  }, [source, runnerHost, sha256, byteLength, mediaType, readSpan]);
  if (mounted?.source !== source) return <MediaStatus loading />;
  return mounted.url === null ? (
    <MediaStatus loading={false} />
  ) : (
    <MediaElement kind={props.kind} url={mounted.url} onRetry={null} />
  );
}

/** A browser without a native artifact bridge can stream published objects. */
function CloudMediaContent(props: {
  readonly epicId: string;
  readonly hostId: string;
  readonly object: MediaObject;
  readonly kind: MediaKind;
  readonly guard: ArtifactObjectGuard | null;
}) {
  const { guard } = props;
  const { sha256, status } = props.object;
  const access = objectAccess(guard, sha256);
  const hostClient = useHostClientForHostId(props.hostId);
  const viewerUserId = useCloudChatViewerId();
  const query = useHostQueryWithResponseMap({
    client: guard?.client ?? hostClient,
    method: "epic.readArtifactObject",
    params: {
      epicId: props.epicId,
      sha256,
      want: { kind: "url" },
    },
    cacheKeyIdentity: [viewerUserId, guard?.scope ?? null],
    ...guardedObjectQuery(guard, sha256),
    // The host may send this address request together with another viewer's
    // identical one, only if that viewer's answer allows: withdrawn by it, the
    // request is asked once more under this viewer's own answer, rather than
    // failing until the next poll.
    resendJoinedWithdrawal: true,
    mapResponse: answeredObjectResponse<EpicReadArtifactObjectResponse>(
      guard,
      sha256,
    ),
    options: {
      // Under a guard, an address is asked for only on an answer naming the
      // object: while the answer is awaited, this waits too, and while the
      // current answer does not name it, the file shows as unavailable.
      enabled: status === "published" && access === "send",
      staleTime: 0,
    },
  });
  const expiresAt = query.data?.kind === "url" ? query.data.expiresAt : null;
  const { refetch } = query;
  useEffect(() => {
    if (expiresAt === null) return;
    const timer = setTimeout(
      () => void refetch(),
      Math.max(1_000, (expiresAt - Date.now()) * 0.8),
    );
    return () => clearTimeout(timer);
  }, [expiresAt, refetch]);
  const url = heldUrl(query.data, guard, sha256);
  if (url !== null)
    return (
      <MediaElement
        kind={props.kind}
        url={url}
        onRetry={async () => {
          if (showHostUpdateNeededForGesture(props.hostId)) return;
          await refetch({ throwOnError: true });
        }}
      />
    );
  if (access === "refused") return <MediaUnavailable />;
  return (
    <MediaStatus
      loading={
        // A reply that arrived while the answer is awaited was discarded;
        // the address is asked for again once the answer names the object.
        ((query.isPending || access === "wait") &&
          status !== "local-only" &&
          status !== "failed" &&
          // An object whose upload state its computer cannot know may never
          // be published here.
          status !== "unknown") ||
        query.data?.kind === "downloading"
      }
    />
  );
}

/** The stream address to play: only while what it was got for holds. */
function heldUrl(
  answer: EpicReadArtifactObjectResponse | undefined,
  guard: ArtifactObjectGuard | null,
  sha256: string,
): string | null {
  if (answer?.kind !== "url" || guard?.holds(sha256) === false) return null;
  return answer.url;
}

/** Media the current answer for it does not name: it plays once one does. */
function MediaUnavailable() {
  return (
    <p role="status" className="p-4 text-muted-foreground">
      This file isn't available right now.
    </p>
  );
}

function MediaStatus({ loading }: { readonly loading: boolean }) {
  return (
    <p role="status" className="p-4 text-muted-foreground">
      {loading
        ? "Loading media…"
        : "This file can't be played here. Save it to open it."}
    </p>
  );
}

/**
 * The video's floating picture-in-picture window. While the video floats,
 * its tile's pane keeps this body mounted (`floating-video-tiles-store.ts`).
 * When the window closes, its minimise and Back to tab buttons leave the
 * video playing, and the reader is brought back to this tile; its Close
 * button pauses the video a moment after the leave, so the play state is
 * read once that pause has landed, and only then is the tile let go.
 */
function useFloatingVideo(video: HTMLVideoElement | null): void {
  const returnToTile = use(ReturnToVideoTileContext);
  const tileInstanceId = use(TileMinimapContext);
  const onSettled = useEffectEvent((): void => {
    // Returning selects the tile, which keeps it mounted once let go.
    if (video?.paused === false) returnToTile?.();
    if (tileInstanceId !== null) setTileVideoFloating(tileInstanceId, false);
  });
  useEffect(() => {
    if (video === null) return;
    let settle: number | undefined;
    const onEnter = (): void => {
      // Floating again: an earlier leave neither returns nor lets go.
      window.clearTimeout(settle);
      notePictureInPictureEntered();
      if (tileInstanceId !== null) setTileVideoFloating(tileInstanceId, true);
    };
    const onLeave = (): void => {
      window.clearTimeout(settle);
      settle = window.setTimeout(onSettled, PICTURE_IN_PICTURE_SETTLE_MS);
    };
    video.addEventListener("enterpictureinpicture", onEnter);
    video.addEventListener("leavepictureinpicture", onLeave);
    return () => {
      window.clearTimeout(settle);
      video.removeEventListener("enterpictureinpicture", onEnter);
      video.removeEventListener("leavepictureinpicture", onLeave);
      // Only closing the tile or its task unmounts a floating video's body.
      // The browser would keep the detached video playing in the window, and
      // on after it, with nothing left to stop it.
      const page = video.ownerDocument;
      if (page.pictureInPictureElement === video) {
        video.pause();
        void page.exitPictureInPicture().catch(() => undefined);
      }
      if (tileInstanceId !== null) setTileVideoFloating(tileInstanceId, false);
    };
  }, [video, tileInstanceId]);
}

function MediaElement({
  kind,
  url,
  onRetry,
}: {
  readonly kind: MediaKind;
  readonly url: string;
  readonly onRetry: (() => Promise<void>) | null;
}) {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  useFloatingVideo(video);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  // A renewed cloud URL must not restart a recording at zero.
  const playback = useRef({ time: 0, playing: false });
  const retry = async (): Promise<void> => {
    setRetrying(true);
    try {
      await onRetry?.();
      setFailedUrl(null);
    } catch {
      // Keep the retry action available when renewing a cloud URL fails.
    } finally {
      setRetrying(false);
    }
  };
  if (failedUrl === url)
    return (
      <div className="flex flex-col items-center gap-2 p-4">
        <p role="status" className="text-muted-foreground">
          Couldn't play this file. Retry, or save it to open it.
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={retrying}
          onClick={() => void retry()}
        >
          Retry
        </Button>
      </div>
    );
  const mediaProps = {
    src: url,
    controls: true,
    preload: "metadata",
    onError: () => setFailedUrl(url),
    onTimeUpdate: (event: SyntheticEvent<HTMLMediaElement>) => {
      if (event.currentTarget.readyState >= 1)
        playback.current.time = event.currentTarget.currentTime;
    },
    onPlay: () => {
      restoreDefaultAudioSession();
      playback.current.playing = true;
    },
    onPause: () => {
      playback.current.playing = false;
    },
    onLoadedMetadata: (event: SyntheticEvent<HTMLMediaElement>) => {
      event.currentTarget.currentTime = playback.current.time;
      if (playback.current.playing)
        void event.currentTarget.play().catch(() => undefined);
    },
  };
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center">
      {kind === "video" ? (
        <video {...mediaProps} ref={setVideo} className="max-h-full max-w-full">
          <track kind="captions" />
        </video>
      ) : (
        <audio {...mediaProps}>
          <track kind="captions" />
        </audio>
      )}
    </div>
  );
}

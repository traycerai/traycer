/**
 * Map getStats reports independently of the peer and timers for Map-based
 * tests. The session adds frame timings from requestVideoFrameCallback
 * metadata and DataChannel RTT from a ping.
 */
import { browserScreencastIcePairTypeSchema } from "@traycer/protocol/host/browser/contracts";
import type { WebrtcVideoStatsSample } from "@/lib/browser-view/tiles/webrtc-media-registry";

type WebrtcVideoStatsReportFields = Omit<
  WebrtcVideoStatsSample,
  | "glassToGlassMs"
  | "glassToGlassP95Ms"
  | "networkPlusJitterMs"
  | "decodeCompositeMs"
  | "dataChannelRttMs"
>;

/** One `RTCStatsReport` entry: an untyped bag carrying its own `type` discriminant. */
type StatRecord = Record<string, unknown>;

function isStatRecord(value: unknown): value is StatRecord {
  return typeof value === "object" && value !== null;
}

function numberField(record: StatRecord, key: string): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function inboundVideoRtp(report: RTCStatsReport): StatRecord | null {
  for (const value of report.values()) {
    if (!isStatRecord(value)) continue;
    if (value.type === "inbound-rtp" && value.kind === "video") return value;
  }
  return null;
}

export interface VideoDecodeProgress {
  readonly received: number;
  readonly decoded: number;
}

/** Compare complete inbound frames with decoder output when both are reported. */
export function readVideoDecodeProgress(
  report: RTCStatsReport,
): VideoDecodeProgress | null {
  const inbound = inboundVideoRtp(report);
  const received = inbound?.framesReceived;
  const decoded = inbound?.framesDecoded;
  if (
    typeof received !== "number" ||
    typeof decoded !== "number" ||
    !Number.isFinite(received) ||
    !Number.isFinite(decoded)
  ) {
    return null;
  }
  return { received, decoded };
}

/**
 * The inbound video RTP stat's jitter, in milliseconds - `null` when the report
 * carries none yet (pre-first-sample). Read by the registry's adaptive
 * jitter-buffer tuning, which needs this one field and not the whole shape.
 */
export function inboundVideoJitterMs(report: RTCStatsReport): number | null {
  const jitter = inboundVideoRtp(report)?.jitter;
  return typeof jitter === "number" ? jitter * 1000 : null;
}

/** The stat entries `mapWebrtcVideoStats` needs, indexed in one pass. */
interface CollectedStats {
  transport: StatRecord | null;
  /**
   * Only consulted when no `transport` stat names the selected pair (older
   * Chrome, or a synthetic report in a test): after an ICE restart more than
   * one pair can carry `nominated: true`, so `state === "succeeded"` narrows
   * it further - a still-checking pair from a fresh restart must not win over
   * a genuinely connected one.
   */
  nominatedPair: StatRecord | null;
  inboundRtp: StatRecord | null;
  readonly candidatePairsById: Map<string, StatRecord>;
  readonly localCandidatesById: Map<string, StatRecord>;
}

function collectStats(report: RTCStatsReport): CollectedStats {
  const collected: CollectedStats = {
    transport: null,
    nominatedPair: null,
    inboundRtp: null,
    candidatePairsById: new Map<string, StatRecord>(),
    localCandidatesById: new Map<string, StatRecord>(),
  };
  const { candidatePairsById, localCandidatesById } = collected;

  for (const value of report.values()) {
    if (!isStatRecord(value)) continue;
    const id = typeof value.id === "string" ? value.id : null;
    if (value.type === "inbound-rtp" && value.kind === "video") {
      collected.inboundRtp ??= value;
    } else if (value.type === "transport") {
      collected.transport ??= value;
    } else if (value.type === "candidate-pair" && id !== null) {
      candidatePairsById.set(id, value);
      if (
        collected.nominatedPair === null &&
        value.nominated === true &&
        value.state === "succeeded"
      ) {
        collected.nominatedPair = value;
      }
    } else if (value.type === "local-candidate" && id !== null) {
      localCandidatesById.set(id, value);
    }
  }
  return collected;
}

export function mapWebrtcVideoStats(
  report: RTCStatsReport,
): WebrtcVideoStatsReportFields | null {
  const {
    transport,
    nominatedPair,
    inboundRtp,
    candidatePairsById,
    localCandidatesById,
  } = collectStats(report);
  if (inboundRtp === null) return null;

  const selectedPairId = transport?.selectedCandidatePairId;
  const selectedPair =
    (typeof selectedPairId === "string"
      ? candidatePairsById.get(selectedPairId)
      : undefined) ?? nominatedPair;
  const localCandidateId = selectedPair?.localCandidateId;
  const localCandidate =
    typeof localCandidateId === "string"
      ? localCandidatesById.get(localCandidateId)
      : undefined;

  return {
    framesDecoded: numberField(inboundRtp, "framesDecoded"),
    framesDropped: numberField(inboundRtp, "framesDropped"),
    // Late or duplicate packets can make the signed RTC count negative.
    // Clamp it here so the wire parser accepts the sample.
    packetsLost: Math.max(0, numberField(inboundRtp, "packetsLost")),
    jitterMs: numberField(inboundRtp, "jitter") * 1000,
    roundTripTimeMs:
      selectedPair === null
        ? 0
        : numberField(selectedPair, "currentRoundTripTime") * 1000,
    // The wire vocabulary is closed; anything else the DOM reports is "unknown".
    iceCandidatePairType: browserScreencastIcePairTypeSchema
      .catch("unknown")
      .parse(localCandidate?.candidateType),
  };
}

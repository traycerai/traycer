import { noteHostHandoff } from "../dispatch-lifetime";
import { encodeMuxMessageBody } from "../chunking";
import { decodeMuxFrame, encodeMuxFrame, MuxFrameType } from "../mux";
import type { ResumeLedger } from "../resume-ledger";

export class WithdrawableWrite {
  first: number | null = null;
  replaced = false;
  handedOff = false;
  abandoned = false;

  constructor(
    public signal: AbortSignal | null,
    public shouldWithdraw: ((handedOff: boolean) => boolean) | null,
  ) {}

  releaseCaller(): void {
    this.signal = null;
    this.shouldWithdraw = null;
  }
}

/**
 * A resume is a suffix of the original ordinal space. Only the first slot
 * can decide for a whole message. If the peer counted it, that slot never
 * comes back through the writer and its partial body must finish normally.
 */
export class WithdrawableWrites {
  private readonly slots = new Map<number, WithdrawableWrite>();

  record(index: number, attempt: WithdrawableWrite): void {
    attempt.first ??= index;
    this.slots.set(index, attempt);
  }

  trackStream(
    signal: AbortSignal,
    ledger: ResumeLedger,
    nextSeq: () => number,
  ): () => number {
    const attempt = new WithdrawableWrite(signal, () => signal.aborted);
    return () => {
      // The serialized scheduler draws seq at pull, reserving the next
      // ordinal until commitment. A masked send dropped before pull has no slot.
      this.record(ledger.sent, attempt);
      return nextSeq();
    };
  }

  isFirst(index: number): boolean {
    return this.slots.get(index)?.first === index;
  }

  prune(ledger: ResumeLedger): void {
    for (const index of this.slots.keys()) {
      // The uncounted first frame follows the whole acknowledged prefix.
      if (index === ledger.sent || ledger.retains(index)) break;
      this.slots.delete(index);
    }
  }

  /** A replay of a counted write never takes the same attempt twice. */
  handedOff(index: number): void {
    const attempt = this.slots.get(index);
    if (
      !attempt ||
      attempt.first !== index ||
      attempt.replaced ||
      attempt.handedOff
    )
      return;
    attempt.handedOff = true;
    noteHostHandoff(attempt.signal);
  }

  /** Called after sealing, immediately before committing to a socket write. */
  replace(
    index: number,
    plaintext: Uint8Array,
    ledger: ResumeLedger,
  ): Uint8Array | null {
    const attempt = this.slots.get(index);
    if (
      !attempt ||
      (plaintext[1] !== MuxFrameType.STREAM_FRAME &&
        plaintext[1] !== MuxFrameType.REQUEST)
    )
      return null;
    if (!attempt.replaced) {
      if (
        attempt.first !== index ||
        (!attempt.abandoned && !attempt.shouldWithdraw?.(attempt.handedOff))
      )
        return null;
      attempt.replaced = true;
    }
    // A grant is acted on only on stream zero. On the original nonzero
    // stream this consumes exactly the outstanding seq and the original
    // QoS debit, but neither opens a stream nor invokes its application.
    const { streamId, seq, qos } = decodeMuxFrame(plaintext);
    const replacement = encodeMuxFrame({
      type: MuxFrameType.CREDIT,
      streamId,
      seq,
      qos,
      chunked: false,
      chunkFirst: false,
      chunkLast: false,
      compressed: false,
      json: null,
      binary: encodeMuxMessageBody({ credits: 0 }, null),
    });
    // A final tiny chunk can be smaller than a grant in a full ring. Keep
    // the irreversible decision for every retained ordinal even then: the
    // next resume goes through this same check before it can write the slot.
    ledger.replace(index, replacement);
    return replacement;
  }
}

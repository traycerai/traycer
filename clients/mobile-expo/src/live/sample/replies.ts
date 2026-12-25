import type { SampleReply } from "./chat-host";

/** A bot thinks for a moment, then sends one whole message. */
export function sends(message: string): SampleReply {
  return (turn) => {
    const timers = [
      setTimeout(() => turn.send(message), 1200),
      setTimeout(() => turn.finish(), 1600),
    ];
    return () => timers.forEach(clearTimeout);
  };
}

/** An agent writes its answer piece by piece. */
export function writes(
  pieces: (index: number) => string | null,
  everyMs: number,
): SampleReply {
  return (turn) => {
    let index = 0;
    const timer = setInterval(() => {
      const piece = pieces(index++);
      if (piece === null) turn.finish();
      else turn.write(piece);
    }, everyMs);
    return () => clearInterval(timer);
  };
}

import type { Answer, HostMethod, Params } from "../../directory/rpc";

/** Who asked, and through which of the sample's computers. */
export interface SampleCall {
  readonly hostId: string;
  readonly userId: string;
  readonly signal: AbortSignal | null;
}

/**
 * What the sample's computers answer, by host method. A method no area
 * answers is refused, as a computer that is too old for it would.
 */
export type SampleAnswers = {
  readonly [M in HostMethod]?: (
    params: Params<M>,
    call: SampleCall,
  ) => Answer<M> | Promise<Answer<M>>;
};

/** What a simulated computer says when it turns a request or a stream down. */
export class SampleRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly missingMethod: string | null,
  ) {
    super(message);
  }
}

/** Turns a request or a stream down, with a code as a real computer sends it. */
export function refuse(code: string, message: string): never {
  throw new SampleRefusal(code, message, null);
}

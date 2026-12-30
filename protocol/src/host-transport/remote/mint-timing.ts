// Kit only. One record per POST, including mints for hosts outside a Send.
// Ordinals are private to this JS runtime. No stable cross-window identifier.
const runtime = performance.timeOrigin;
const targets = new Map<string, number>();
const owners = new WeakMap<object, number>();
const traces = new WeakMap<object, MintTiming>();
let nextTarget = 0;
let nextOwner = 0;
let nextAttempt = 0;

function targetNumber(host: string): number {
  const known = targets.get(host);
  if (known !== undefined) return known;
  if (targets.size >= 512) targets.clear();
  targets.set(host, ++nextTarget);
  return nextTarget;
}

function ordinal(owner: object): number {
  const known = owners.get(owner);
  if (known !== undefined) return known;
  owners.set(owner, ++nextOwner);
  return nextOwner;
}

export type MintTrigger =
  | "start" | "permit" | "host-reattached" | "peer-gone:suspended" | "credential" | "resume" | "forced" | "retry"
  | "backoff" | "link-loss" | "withheld" | "renewal"
  | "active-chat" | "user-retry"
  | "wake-network" | "wake-resume" | "wake-online" | "pending-forced-redial"
  | "watch-directory" | "watch-fatal" | "watch-replaced" | "watch";

export function mintTrigger(reason: string, fallback: MintTrigger): MintTrigger {
  switch (reason) {
    case "credential available":
      return "credential";
    case "active-chat":
    case "user-retry":
    case "wake-network":
    case "wake-resume":
    case "wake-online":
    case "pending-forced-redial":
      return reason;
    default:
      return fallback;
  }
}

// The watch and a normal RPC can use the same messenger. Only attribute
// start() on the synchronous watch call stack, never the next unrelated RPC.
let watch: { host: string; trigger: MintTrigger } | undefined;
export function watchTiming(directory: boolean) {
  const replaced = new Map<string, MintTrigger>();
  return {
    ending(host: string, ended: boolean, session: { terminalFatal(): unknown }) {
      replaced.set(host, ended && directory && session.terminalFatal() !== null
        ? "watch-fatal" : "watch-replaced");
    },
    start(host: string, session: { start(): void }) {
      const trigger = replaced.get(host) ?? (directory ? "watch-directory" : "watch");
      const previous = watch;
      watch = { host, trigger };
      try {
        session.start();
      } finally {
        watch = previous;
      }
    },
  };
}

export function startTrigger(host: string): MintTrigger {
  return watch?.host === host ? watch.trigger : "start";
}

// Attach ownership is wrapped twice before reaching the actual send function.
export function followMint(from: object, to: object): void {
  const timing = traces.get(from);
  if (timing) traces.set(to, timing);
}

type Post = {
  startedMs: number;
  elapsedMs: number;
  outcome: string;
  lease: number;
  use: "unused" | "queued" | "dialed" | "no-socket" | "reauth" | "local" | "legacy";
};

export class MintTiming {
  readonly mint = ++nextAttempt;
  private readonly target: number;
  private readonly session: number;
  private readonly source: string;
  private readonly posts: Post[] = [];
  private readonly answers = new WeakMap<object, Post>();
  private finished = false;

  constructor(
    current: object,
    host: string,
    session: object | null,
    private readonly leg: "fresh" | "claim" | "reauth" | "local" | "legacy",
    private readonly trigger: MintTrigger,
    source: string | undefined,
  ) {
    this.target = targetNumber(host);
    this.session = session === null ? 0 : ordinal(session);
    this.source = source === "host-messenger" || source === "host-stream" ||
      source === "explicit-open" || source === "other-origin-copy-delta"
      ? source : "unknown";
    traces.set(current, this);
  }

  static post(current: object, lease: object, startedMs: number,
    request: Promise<{ kind: string } | { kind: "ok"; grant: object }>): void {
    const timing = traces.get(current);
    if (!timing) return;
    const post = timing.record(startedMs);
    post.lease = ordinal(lease);
    void request.then((result) => {
      post.elapsedMs = Date.now() - startedMs;
      post.outcome = result.kind;
      if ("grant" in result) timing.answers.set(result.grant, post);
    }, () => {
      post.elapsedMs = Date.now() - startedMs;
    });
  }

  record(startedMs: number): Post {
    const post: Post = { startedMs, lease: 0, elapsedMs: 0, outcome: "threw", use: "unused" };
    this.posts.push(post);
    return post;
  }

  socket(grant: object, socket: { observeDial(record: (dialed: boolean) => void): void }): void {
    const post = this.answers.get(grant);
    if (!post) return;
    post.use = "queued";
    socket.observeDial((dialed) => {
      post.use = dialed ? "dialed" : "no-socket";
      if (this.finished) this.emit();
    });
  }

  reauthorized(grant: object): void {
    const post = this.answers.get(grant);
    if (post) post.use = "reauth";
  }

  finish(): void {
    this.finished = true;
    if (this.posts.length && !this.posts.some((post) => post.use === "queued")) this.emit();
  }

  private emit(): void {
    const { mint, target, session, leg, trigger, source, posts } = this;
    setTimeout(() => {
      for (const [index, post] of posts.entries()) {
        console.info("[awake-session] mint " + JSON.stringify({
          runtime, target, session, mint, leg, trigger, source,
          post: index + 1, ...post,
        }));
      }
    }, 0);
  }
}

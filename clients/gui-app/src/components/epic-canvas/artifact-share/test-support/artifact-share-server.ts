/**
 * One artifact's sharing as the server keeps it, for a personal task. A reply
 * carries the sharing as it was when the request was handled, however late the
 * reply is delivered.
 */
import type {
  GetArtifactShareResponse,
  PersonalArtifactShare,
  UpdateArtifactShareRequest,
  UpdateArtifactShareResponse,
} from "@traycer/protocol/host/epic/unary-schemas";

type ShareRequestKind = "read" | "update";

type ShareEdit = Pick<
  UpdateArtifactShareRequest,
  "publicLink" | "commentingEnabled" | "addInvites" | "removeInvites"
>;

type NothingToShare = Extract<
  UpdateArtifactShareResponse,
  { audience: "none" }
>["reason"];

/** How the server ends a request it has been told not to carry out. */
export type ShareRefusal =
  | { readonly kind: "throw"; readonly error: Error }
  | { readonly kind: "none"; readonly reason: NothingToShare };

export interface ArtifactShareServer {
  readonly read: () => Promise<GetArtifactShareResponse>;
  readonly update: (
    request: UpdateArtifactShareRequest,
  ) => Promise<UpdateArtifactShareResponse>;
  /** The sharing as the server holds it now. */
  readonly current: () => PersonalArtifactShare;
  /** Has the next change's answer say `count` invitations got no email. */
  readonly leaveUnemailed: (count: number) => void;
  /** Changes the sharing as another computer would. */
  readonly changeElsewhere: (edit: Partial<ShareEdit>) => void;
  /** Keeps the replies of `kind` from here on until each is released. */
  readonly hold: (kind: ShareRequestKind) => void;
  /** Delivers the oldest held reply of `kind` and holds no more of them. */
  readonly release: (kind: ShareRequestKind) => void;
  /** Ends the next request of `kind` with `refusal`, changing nothing. */
  readonly refuseNext: (kind: ShareRequestKind, refusal: ShareRefusal) => void;
}

export function createArtifactShareServer(
  initial: Partial<PersonalArtifactShare>,
): ArtifactShareServer {
  let share: PersonalArtifactShare = {
    audience: "personal",
    publicLinkAvailable: true,
    publicUrl: null,
    url: "https://example.com/shared/task/artifact",
    commentingEnabled: false,
    invites: [],
    ...initial,
  };
  let minted = 0;
  const holding = new Set<ShareRequestKind>();
  const held: Record<ShareRequestKind, Array<() => void>> = {
    read: [],
    update: [],
  };
  const refusals = new Map<ShareRequestKind, ShareRefusal>();

  let unemailed: number | null = null;

  function linkAfter(change: ShareEdit["publicLink"]): string | null {
    const mint = (): string => `https://example.com/s/${String(++minted)}`;
    if (change === "off") return null;
    if (change === "on") return share.publicUrl ?? mint();
    if (change === "rotate" && share.publicUrl !== null) return mint();
    return share.publicUrl;
  }

  function apply(edit: ShareEdit): void {
    const invites = new Map(
      share.invites.map((invite) => [invite.email.toLowerCase(), invite]),
    );
    for (const email of edit.removeInvites) invites.delete(email.toLowerCase());
    for (const email of edit.addInvites) {
      const key = email.toLowerCase();
      if (!invites.has(key)) invites.set(key, { email, invitedAt: 1 });
    }
    share = {
      ...share,
      publicUrl: linkAfter(edit.publicLink),
      commentingEnabled: edit.commentingEnabled ?? share.commentingEnabled,
      invites: [...invites.values()],
    };
  }

  function reply<Response>(
    kind: ShareRequestKind,
    handle: () => Response,
  ): Promise<Response> {
    let settle: () => Promise<Response>;
    try {
      const response = structuredClone(handle());
      settle = () => Promise.resolve(response);
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause));
      settle = () => Promise.reject(error);
    }
    if (!holding.has(kind)) return settle();
    return new Promise<void>((resolve) => held[kind].push(resolve)).then(
      settle,
    );
  }

  /** Throws the next request's refusal, or answers why it has nothing. */
  function takeRefusal(kind: ShareRequestKind): NothingToShare | null {
    const refusal = refusals.get(kind);
    refusals.delete(kind);
    if (refusal === undefined) return null;
    if (refusal.kind === "throw") throw refusal.error;
    return refusal.reason;
  }

  return {
    read: () =>
      reply("read", (): GetArtifactShareResponse => {
        const reason = takeRefusal("read");
        if (reason === null) return share;
        if (reason === "team-task")
          throw new Error("a read never answers team-task");
        return { audience: "none", reason };
      }),
    update: (request) =>
      reply("update", (): UpdateArtifactShareResponse => {
        const reason = takeRefusal("update");
        if (reason !== null) return { audience: "none", reason };
        apply(request);
        if (unemailed === null) return share;
        const answer = { ...share, invitesNotEmailed: unemailed };
        unemailed = null;
        return answer;
      }),
    current: () => structuredClone(share),
    leaveUnemailed: (count) => {
      unemailed = count;
    },
    changeElsewhere: (edit) =>
      apply({
        publicLink: null,
        commentingEnabled: null,
        addInvites: [],
        removeInvites: [],
        ...edit,
      }),
    hold: (kind) => {
      holding.add(kind);
    },
    release: (kind) => {
      holding.delete(kind);
      const next = held[kind].shift();
      if (next === undefined) throw new Error(`no ${kind} reply is held`);
      next();
    },
    refuseNext: (kind, refusal) => {
      refusals.set(kind, refusal);
    },
  };
}

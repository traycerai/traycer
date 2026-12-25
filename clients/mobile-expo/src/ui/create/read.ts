import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { keepHeldValues } from "@/stores/epics/open-epic/runtime/keep-held-values";
import { onAccountLeft } from "../auth/account-scope";
import { requestWithin, type Remote } from "./creation";

type Method = keyof HostRpcRegistry & string;
type Params<M extends Method> = RequestOfMethod<HostRpcRegistry, M>;
type Answer<M extends Method> = ResponseOfMethod<HostRpcRegistry, M>;

interface Entry<T> {
  readonly data: T | null;
  readonly error: Error | null;
  readonly loading: boolean;
  readonly readAt: number;
}

export interface Read<T> extends Entry<T> {
  /** Asks again now. Resolves when the answer or the refusal is in. */
  readonly refresh: () => Promise<void>;
}

const NOTHING: Entry<never> = {
  data: null,
  error: null,
  loading: false,
  readAt: 0,
};
const FRESH_MS = 10_000;
const KEPT = 40;

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * One host method as a shared, bounded cache: a chip and the sheet it opens
 * read the same answer, and a repeated question shows its last answer while
 * the new one loads. Lives as long as the app, so make one per module; what it
 * holds goes when the account leaves the phone.
 */
export class HostRead<M extends Method> {
  private readonly entries = new Map<string, Entry<Answer<M>>>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly listeners = new Set<() => void>();
  private changes = 0;

  constructor(
    private readonly method: M,
    /** How long an answer may take. Undefined is the connection's own limit. */
    private readonly timeoutMs: number | undefined,
  ) {
    onAccountLeft(() => {
      this.entries.clear();
      this.pending.clear();
      this.changed();
    });
  }

  /** Grows with every change, for a reader of several questions at once. */
  revision = () => this.changes;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private changed() {
    this.changes += 1;
    for (const listener of this.listeners) listener();
  }

  private write(key: string, entry: Entry<Answer<M>>) {
    this.entries.delete(key);
    this.entries.set(key, entry);
    for (const old of this.entries.keys()) {
      if (this.entries.size <= KEPT) break;
      if (!this.pending.has(old)) this.entries.delete(old);
    }
    this.changed();
  }

  read(key: string | null): Entry<Answer<M>> {
    return key === null ? NOTHING : (this.entries.get(key) ?? NOTHING);
  }

  static key(remote: Remote, params: object): string {
    return remote.hostId + "\n" + JSON.stringify(params);
  }

  /** Stores an answer that came another way, as a forced refresh does. */
  put(remote: Remote, params: Params<M> & object, data: Answer<M>) {
    const key = HostRead.key(remote, params);
    this.write(key, {
      data: keepHeldValues(this.read(key).data, data),
      error: null,
      loading: false,
      readAt: Date.now(),
    });
  }

  /** Drops this computer's answers, so the next reader asks again. */
  forget(remote: Remote) {
    for (const key of this.entries.keys())
      if (key.startsWith(remote.hostId + "\n") && !this.pending.has(key))
        this.entries.delete(key);
    this.changed();
  }

  load(remote: Remote, params: Params<M> & object): Promise<void> {
    return this.loadAs(remote, params, params);
  }

  /** Asks `params` and keeps the answer as the one to `question`. */
  loadAs(
    remote: Remote,
    params: Params<M> & object,
    question: Params<M> & object,
  ): Promise<void> {
    const key = HostRead.key(remote, question);
    const already = this.pending.get(key);
    if (already !== undefined)
      return params === question
        ? already
        : already.then(() => this.loadAs(remote, params, question));
    const run: Promise<void> = requestWithin(
      remote,
      this.method,
      params,
      this.timeoutMs,
    ).then(
      (data) => {
        if (this.pending.get(key) !== run) return;
        this.pending.delete(key);
        this.put(remote, question, data);
      },
      (error: unknown) => {
        if (this.pending.get(key) !== run) return;
        this.pending.delete(key);
        this.write(key, {
          ...this.read(key),
          error: asError(error),
          loading: false,
        });
      },
    );
    this.pending.set(key, run);
    this.write(key, { ...this.read(key), loading: true });
    return run;
  }
}

/** Reads `params`, or nothing while either is null. */
export function useHostRead<M extends Method>(
  source: HostRead<M>,
  remote: Remote | null,
  params: (Params<M> & object) | null,
): Read<Answer<M>> {
  const key =
    remote === null || params === null ? null : HostRead.key(remote, params);
  const entry = useSyncExternalStore(source.subscribe, () => source.read(key));
  // Callers build the parameters on every render, so `key` says when they change.
  const latest = useRef(params);
  useLayoutEffect(() => {
    latest.current = params;
  });
  const refresh = useCallback(() => {
    const wanted = latest.current;
    return remote === null || key === null || wanted === null
      ? Promise.resolve()
      : source.load(remote, wanted);
  }, [source, remote, key]);
  useEffect(() => {
    if (key === null) return;
    const held = source.read(key);
    if (held.data === null || Date.now() - held.readAt > FRESH_MS)
      void refresh();
  }, [source, key, refresh]);
  return { ...entry, refresh };
}

/** The answers to several questions of one method, in order. */
export function useHostReads<M extends Method>(
  source: HostRead<M>,
  remote: Remote | null,
  questions: readonly (Params<M> & object)[],
): readonly Entry<Answer<M>>[] {
  const revision = useSyncExternalStore(source.subscribe, source.revision);
  const asked = remote === null ? "" : JSON.stringify(questions);
  const latest = useRef(questions);
  useLayoutEffect(() => {
    latest.current = questions;
  });
  useEffect(() => {
    if (remote === null || asked === "") return;
    for (const question of latest.current)
      if (source.read(HostRead.key(remote, question)).data === null)
        void source.load(remote, question);
  }, [source, remote, asked]);
  return useMemo(
    () =>
      remote === null
        ? []
        : questions.map((question) =>
            source.read(HostRead.key(remote, question)),
          ),
    // `asked` stands for the questions and `revision` for their answers.
    [source, remote, asked, revision],
  );
}

export const folderSummaries = new HostRead(
  "worktree.listByWorkspacePaths",
  undefined,
);
export const repoPaths = new HostRead(
  "workspace.resolvePathsByRepoIdentifiers",
  undefined,
);
export const branchLists = new HostRead("worktree.listBranches", undefined);
export const folderListings = new HostRead(
  "workspace.browseFolders",
  undefined,
);
export const folderFacts = new HostRead("workspace.prepareFolders", undefined);
export const hostWorktrees = new HostRead("worktree.listAllForHost", undefined);

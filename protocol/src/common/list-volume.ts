import { isListRead, type ListRead } from "./list-read";

const lists = [
  "sandboxes",
  "hosts",
  "chats",
  "status",
  "records",
  "tools",
  "prs",
] as const;
type List = (typeof lists)[number];
type Platform = "desktop" | "phone" | "host";
type Observation = {
  list: List;
  accepted: number;
  fallbacks: number;
  ageMs: number | null;
};
type Loss = { count: number; ms: number };
export interface SandboxPatchCounts {
  changedRows: number;
  activityOnlyRows: number;
  activityOnlyBytes: number;
  avoidableBytes: number;
}

type Interval = {
  sandboxPatchTotals?: SandboxPatchCounts;
  sandboxPatches?: (SandboxPatchCounts & { read: ListRead })[];
  backlog?: Loss;
  transport?: Loss;
  activeMs: number;
  idleMs: number;
  observations: Observation[];
};
export const MAX_LIST_REPORT_MS = 900_000;
const day = 86_400_000;
// One day of history must span train and RC numbers. Both services use
// this expression, also checked against the bucket metric's label filter.
export const LIST_VOLUME_RELEASE =
  /^(other|2[.][0-4][.]([0-9]|1[0-9])(-rc|-staging)?)$/u;
const releasePattern =
  /^\d{1,2}\.\d{1,3}\.\d{1,3}(?:-rc\.\d{1,3}|-staging\.\d{1,7})?$/u;

// Keep the original IPC field strict. Only the last HTTP hop may append
// diagnostics. An older server ignores the unfamiliar attribution.
export function parseListVolume(value: unknown) {
  if (typeof value !== "string" || value.length > 512) return null;
  const [read, platform, release, activity, active, idle, ...rows] =
    value.split(";");
  const stamp = rows[0]?.startsWith("@") ? rows.shift() : undefined;
  if (stamp && !/^@\d{13}\.\d{1,16}$/u.test(stamp)) return null;
  if (
    !isListRead(read) ||
    (platform !== "host" && platform !== "desktop" && platform !== "phone") ||
    (release !== "other" && !releasePattern.test(release)) ||
    (activity !== "active" && activity !== "idle") ||
    !validCount(active) ||
    !validCount(idle) ||
    rows.length > lists.length
  )
    return null;
  const observations: Observation[] = [];
  for (const row of rows) {
    const [name, accepted, fallbacks, age, extra] = row.split("/");
    const list = lists.find((item) => item === name);
    if (
      !list ||
      observations.some((item) => item.list === list) ||
      extra !== undefined ||
      !validCount(accepted) ||
      !validCount(fallbacks) ||
      (age !== "-" && !validCount(age))
    )
      return null;
    observations.push({
      list,
      accepted: Number(accepted),
      fallbacks: Number(fallbacks),
      ageMs: age === "-" ? null : Number(age),
    });
  }
  const channel = release.replace(/-(rc|staging)[.]\d+$/u, "-$1");
  return {
    read,
    platform,
    release: LIST_VOLUME_RELEASE.test(channel) ? channel : "other",
    activity,
    stamp,
    activeMs: Number(active),
    idleMs: Number(idle),
    observations,
  };
}

function validCount(value: string): boolean {
  return /^\d{1,8}$/u.test(value) && Number(value) <= day;
}

// One clock in the process doing the HTTP reads. Never one per window,
// credential, task or endpoint. The timer only writes a local summary.
class ListVolume {
  private reader: {
    stamp: (read: ListRead, drain: boolean) => string;
    note: (list: List, event: "accepted" | "fallbacks") => void;
    sandboxPatch: (read: ListRead, counts: SandboxPatchCounts) => void;
    failed: (ms: number) => void;
    close: () => void;
  } | null = null;

  start(
    platform: Platform,
    version: string,
    active: () => boolean,
    log: (interval: Interval) => void,
  ): () => void {
    this.reader?.close();
    // Retain the existing HTTP grammar for older services. Normalize on receipt.
    const train = version.replace(/(-staging\.\d{1,7})\.g[0-9a-f]{7}$/u, "$1");
    const release = releasePattern.test(train) ? train : "other";
    const isActive = () => {
      try {
        return active();
      } catch {
        // A disappearing window or connection cannot prevent a dispatch.
        return false;
      }
    };
    const now = () => Math.floor(performance.now());
    let last = now();
    let busy = isActive();
    let activeMs = 0;
    let idleMs = 0;
    const events = new Map<
      List,
      { accepted: number; fallbacks: number; last: number | null }
    >();
    const patches = new Map<ListRead, SandboxPatchCounts>();
    const emptyPatch = {
      changedRows: 0,
      activityOnlyRows: 0,
      activityOnlyBytes: 0,
      avoidableBytes: 0,
    };
    let patchTotals = { ...emptyPatch };
    const pending: Interval = { activeMs: 0, idleMs: 0, observations: [] };
    const sample = () => {
      const time = now();
      const elapsed = time - last;
      if (elapsed >= 0 && elapsed <= 120_000) {
        if (busy) activeMs += elapsed;
        else idleMs += elapsed;
      }
      last = time;
      busy = isActive();
    };
    let transport: Loss | undefined;
    const minutes: { activeMs: number; idleMs: number }[] = [];
    const tick = () => {
      sample();
      if (activeMs + idleMs > 0) minutes.push({ activeMs, idleMs });
      pending.activeMs += activeMs;
      pending.idleMs += idleMs;
      const excess = pending.activeMs + pending.idleMs - MAX_LIST_REPORT_MS;
      let trim = excess;
      while (trim > 0) {
        const oldest = minutes[0];
        const total = oldest.activeMs + oldest.idleMs;
        const removed = Math.min(trim, total);
        const activeRemoved = Math.round((removed * oldest.activeMs) / total);
        oldest.activeMs -= activeRemoved;
        oldest.idleMs -= removed - activeRemoved;
        pending.activeMs -= activeRemoved;
        pending.idleMs -= removed - activeRemoved;
        trim -= removed;
        if (removed === total) minutes.shift();
      }
      // Bound storage even when the timer fires early for many ticks.
      if (minutes.length > 16) {
        const oldest = minutes.shift();
        if (oldest) {
          minutes[0].activeMs += oldest.activeMs;
          minutes[0].idleMs += oldest.idleMs;
        }
      }
      const observations: Observation[] = [];
      for (const [list, row] of events) {
        const ageMs = row.last === null ? null : Math.min(day, last - row.last);
        observations.push({
          list,
          accepted: row.accepted,
          fallbacks: row.fallbacks,
          ageMs,
        });
        let total = pending.observations.find((item) => item.list === list);
        if (!total) {
          total = { list, accepted: 0, fallbacks: 0, ageMs };
          pending.observations.push(total);
        }
        total.accepted = Math.min(day, total.accepted + row.accepted);
        total.fallbacks = Math.min(day, total.fallbacks + row.fallbacks);
        total.ageMs = ageMs;
        row.accepted = row.fallbacks = 0;
      }
      const interval: Interval = { activeMs, idleMs, observations };
      // Patch estimates belong to the local minute only. Keep the HTTP
      // observations and their backlog independent of this breakdown.
      if (patches.size) {
        // The desktop logger keeps only the first 20 entries of an array.
        interval.sandboxPatchTotals = patchTotals;
        patchTotals = { ...emptyPatch };
        interval.sandboxPatches = Array.from(patches, ([read, counts]) => ({
          read,
          ...counts,
        }));
        patches.clear();
      }
      if (excess > 0) interval.backlog = { count: 1, ms: excess };
      if (transport) interval.transport = transport;
      transport = undefined;
      activeMs = idleMs = 0;
      log(interval);
    };
    const timer = setInterval(tick, 60_000);
    if (
      typeof timer === "object" &&
      timer !== null &&
      "unref" in timer &&
      typeof timer.unref === "function"
    )
      timer.unref();
    const close = () => {
      clearInterval(timer);
      if (this.reader?.close === close) this.reader = null;
    };
    this.reader = {
      close,
      failed: (ms) => {
        transport ??= { count: 0, ms: 0 };
        transport.count++;
        transport.ms += ms;
      },
      note: (list, event) => {
        const row = events.get(list) ?? {
          accepted: 0,
          fallbacks: 0,
          last: null,
        };
        row[event]++;
        if (event === "accepted") row.last = now();
        events.set(list, row);
      },
      sandboxPatch: (read, counts) => {
        const total = patches.get(read) ?? { ...emptyPatch };
        for (const field of [
          "changedRows",
          "activityOnlyRows",
          "activityOnlyBytes",
          "avoidableBytes",
        ] as const)
          for (const bucket of [total, patchTotals])
            bucket[field] = Math.min(
              Number.MAX_SAFE_INTEGER,
              bucket[field] + counts[field],
            );
        patches.set(read, total);
      },
      stamp: (read, drain) => {
        sample();
        const prefix = [read, platform, release, busy ? "active" : "idle"];
        if (!drain) return [...prefix, 0, 0].join(";");
        // One attempt, including on refusal. Local logs retain each minute.
        // The stamp distinguishes reports, never readers or accounts.
        const report = [
          ...prefix,
          pending.activeMs,
          pending.idleMs,
          ...(minutes.length || pending.observations.length
            ? [`@${Date.now()}.${Math.floor(Math.random() * 1e15)}`]
            : []),
          ...pending.observations.map((row) =>
            [row.list, row.accepted, row.fallbacks, row.ageMs ?? "-"].join("/"),
          ),
        ];
        minutes.length = 0;
        pending.activeMs = pending.idleMs = 0;
        pending.observations = [];
        return report.join(";");
      },
    };
    return close;
  }

  sandboxPatch(read: ListRead, counts: SandboxPatchCounts): void {
    this.reader?.sandboxPatch(read, counts);
  }

  note(list: List, event: "accepted" | "fallbacks"): void {
    this.reader?.note(list, event);
  }

  // Observe only the carrier's transport, before status or body handling.
  // Keep the original promise and rejection for the caller's retry policy.
  dispatch<T>(
    header: string | null | undefined,
    send: () => Promise<T>,
  ): Promise<T> {
    const reader = this.reader;
    if (!reader || !header?.includes(";@")) return send();
    const failed = () => {
      const report = parseListVolume(header);
      if (report?.stamp) reader.failed(report.activeMs + report.idleMs);
    };
    try {
      const result = send();
      void result.catch(failed);
      return result;
    } catch (error) {
      failed();
      throw error;
    }
  }

  header(read: ListRead, drain: boolean): string {
    return this.reader?.stamp(read, drain) ?? read;
  }
}

export const listVolume = new ListVolume();

/**
 * Fixtures for directory-reader tests. Bind S and K labels to distinct valid
 * fixture keys. S1-alt encodes S1 differently. A missing revision is legacy,
 * a missing K is an omitted requested field. X and Y are remote IDs.
 * A and B have independent authority unless an issue names a population.
 * A read issues and finishes a fresh full GET. Split reads use request IDs.
 * Coverage is proven unless marked unknown. Assertions are per step, except
 * counts which are cumulative. A correction issue consumes the indicated
 * automatic GET. Invalid row checks apply where the envelope still parses.
 * A first-listener step arms the next publication. A pause starts a write
 * without awaiting it. The strict check can hold an unchanged row even
 * without a rename. Settle releases the pause and observes completion.
 * N and M refer to X. Display never grants use.
 */
type Row = {
  id: "X" | "Y";
  revision?: string;
  s: "S1" | "S1-alt" | "S2" | "invalid";
  k?: "K1" | "K2" | "invalid" | null;
  owner?: "personal" | "team" | "claim-only";
};
type Decision =
  | "present"
  | "absent"
  | "withdrawn"
  | "withheld"
  | "conflict"
  | "missing-key"
  | "save-failed"
  | "unknown-coverage"
  | "excluded";
type Check = {
  x?: Decision;
  y?: Decision;
  yRevision?: string;
  n?: string | null;
  m?: string | null;
  diskN?: string | null;
  diskK?: "K1" | "K2" | null;
  accepted?: Row;
  displayX?: string | null;
  complete?: boolean;
  corrections?: number;
  freshRequired?: boolean;
  info?: number;
  sweeps?: number;
  removals?: number;
  absenceSamples?: number;
  ownerChanges?: number;
  outcome?: "discarded" | "timeout" | "network" | "invalid-envelope";
  nextDial?: "hybrid" | "blocked";
  attachedSurvives?: boolean;
  localUnchanged?: boolean;
  secondListener?: readonly string[];
};
type Caller = "A" | "B";
type Step = (
  | {
      op: "read";
      caller: Caller;
      rows: readonly Row[];
      coverage?: "unknown";
      save?: "fail";
      malformedEnvelope?: true;
    }
  | {
      op: "issue";
      request: string;
      caller: Caller;
      population?: string;
      reserve?: "X";
      budgetMs?: number;
    }
  | {
      op: "answer";
      request: string;
      rows: readonly Row[];
      pause?: "sync" | "strict-check" | "before-rename";
    }
  | { op: "fail"; request: string; cause: "network" | "timeout" }
  | { op: "settle"; request: string }
  | { op: "check"; request: string; caller: Caller }
  | {
      op:
        | "restart"
        | "attach"
        | "add-local-twin"
        | "renew"
        | "withdraw"
        | "regrant-identical"
        | "evict"
        | "lookup"
        | "cache-replay";
      caller: Caller;
    }
  | {
      op: "first-listener";
      action: "withdraw-and-regrant" | "evict";
      nested: readonly Row[];
    }
) & { expect?: Check };
type Scenario = { name: string; steps: readonly Step[] };

const legacy: Row = { id: "X", s: "S1", k: null };
const keyed: Row = { ...legacy, k: "K1" };
const x7: Row = { ...keyed, revision: "7" };
const x10: Row = { ...keyed, revision: "10" };
const y10: Row = { ...x10, id: "Y" };
const y11: Row = { ...y10, revision: "11" };
const x15: Row = { id: "X", revision: "15", s: "S2", k: "K2" };
const x19: Row = { ...x15, revision: "19" };
const missing: Row = { ...x15, k: null };
const seed: Step = {
  op: "read",
  caller: "A",
  rows: [x7],
  expect: { x: "present", n: "7", m: "7", info: 0 },
};
const issueA: Step = { op: "issue", caller: "A", request: "a" };
const issueB: Step = { op: "issue", caller: "B", request: "b" };
const refresh: Step = { ...issueB, caller: "A" };
const first15: Step = {
  op: "answer",
  request: "a",
  rows: [x15],
  expect: { x: "present", n: "15", m: "15" },
};
const second19: Step = {
  op: "answer",
  request: "b",
  rows: [x19],
  expect: { x: "present", n: "19", m: "19" },
};
const excluded19: Step = {
  op: "answer",
  request: "d",
  rows: [x19],
  expect: { x: "excluded", complete: false },
};
const designated15: Step = {
  op: "answer",
  request: "c",
  rows: [{ ...x15, owner: "team" }],
  expect: {
    x: "present",
    m: "15",
    n: "15",
    ownerChanges: 1,
    absenceSamples: 0,
  },
};
const omitted: Step = {
  op: "answer",
  request: "c",
  rows: [],
  expect: { x: "absent", m: "7", removals: 1, absenceSamples: 1 },
};
const dispute: readonly Step[] = [
  seed,
  { ...issueA, population: "shared" },
  { ...issueB, population: "shared" },
  {
    op: "answer",
    request: "b",
    rows: [],
    expect: { x: "unknown-coverage", complete: false },
  },
  {
    op: "issue",
    caller: "A",
    request: "c",
    population: "shared",
    reserve: "X",
  },
  { op: "issue", caller: "B", request: "d", population: "shared" },
];
const hint: Step = {
  op: "answer",
  request: "a",
  rows: [x19],
  expect: { outcome: "discarded" },
};
const current15: Step = { ...first15, request: "b" };
const pending: Step = {
  op: "read",
  caller: "A",
  rows: [missing],
  expect: { x: "missing-key", n: "7", m: "15", nextDial: "blocked", info: 0 },
};
const x7Null: Row = { ...x7, k: null };

export const hostRegistrationOrderingCases: readonly Scenario[] = [
  {
    name: "legacy contact, match, fill and conflict",
    steps: [
      {
        op: "read",
        caller: "A",
        rows: [legacy],
        expect: { x: "present", n: null, m: null },
      },
      {
        op: "read",
        caller: "A",
        rows: [legacy],
        expect: { x: "present", n: null },
      },
      {
        op: "read",
        caller: "A",
        rows: [keyed],
        expect: { x: "present", m: null },
      },
      {
        op: "read",
        caller: "A",
        rows: [{ ...keyed, s: "S2" }],
        expect: { x: "conflict", m: null, nextDial: "hybrid", info: 0 },
      },
    ],
  },
  {
    name: "decimal bounds, exact order and equivalent static bytes",
    steps: [
      ...["0", "9", "10", "9223372036854775806", "9223372036854775807"].map(
        (revision): Step => ({
          op: "read",
          caller: "A",
          rows: [{ ...keyed, revision }],
          expect: { x: "present", n: revision, m: revision, info: 0 },
        }),
      ),
      {
        op: "read",
        caller: "A",
        rows: [{ ...keyed, s: "S1-alt", revision: "9223372036854775807" }],
        expect: { x: "present", info: 0, corrections: 0 },
      },
      {
        op: "read",
        caller: "B",
        rows: [{ ...keyed, revision: "9223372036854775806" }],
        expect: { x: "withheld", m: "9223372036854775807" },
      },
    ],
  },
  {
    name: "identical replacement and delayed rows",
    steps: [
      seed,
      {
        op: "read",
        caller: "A",
        rows: [{ ...x7, revision: "12" }],
        expect: { n: "12", sweeps: 1, info: 0 },
      },
      ...[x7, keyed, { ...keyed, s: "S2" as const }].map((row): Step => ({
        op: "read",
        caller: "A",
        rows: [row],
        expect: {
          x: "withheld",
          n: "12",
          m: "12",
          sweeps: 1,
          info: 0,
          corrections: 0,
        },
      })),
    ],
  },
  {
    name: "strict equality check at 7 overtaken by two offers of 15",
    steps: [
      seed,
      { op: "issue", caller: "A", request: "old" },
      { op: "answer", request: "old", rows: [x7], pause: "strict-check" },
      issueA,
      issueB,
      { ...first15, pause: "before-rename", expect: { n: "7", m: "15" } },
      {
        ...first15,
        request: "b",
        pause: "before-rename",
        expect: { n: "7", m: "15" },
      },
      {
        op: "settle",
        request: "old",
        expect: { outcome: "discarded", m: "15" },
      },
      {
        op: "settle",
        request: "a",
        expect: { x: "present", n: "15", info: 1 },
      },
      {
        op: "settle",
        request: "b",
        expect: { x: "present", n: "15", info: 1 },
      },
    ],
  },
  {
    name: "independent 15 before 19",
    steps: [
      issueA,
      issueB,
      first15,
      second19,
      {
        op: "lookup",
        caller: "A",
        expect: { x: "withheld", displayX: "15", m: "19" },
      },
    ],
  },
  {
    name: "independent 19 before 15",
    steps: [
      issueA,
      issueB,
      second19,
      {
        ...first15,
        expect: { x: "withheld", n: "19", m: "19", displayX: null },
      },
    ],
  },
  {
    name: "equal observations with independent settlement",
    steps: [
      seed,
      issueA,
      issueB,
      { ...first15, pause: "before-rename", expect: { n: "7", m: "15" } },
      { ...first15, request: "b", pause: "before-rename", expect: { m: "15" } },
      {
        op: "settle",
        request: "a",
        expect: { x: "present", n: "15", info: 1 },
      },
      {
        op: "settle",
        request: "b",
        expect: { x: "present", n: "15", info: 1 },
      },
    ],
  },
  {
    name: "withdrawal and Give preserve a missing K floor across restart",
    steps: [
      seed,
      pending,
      pending,
      {
        op: "restart",
        caller: "A",
        expect: { n: "7", m: "15", diskN: "7", nextDial: "blocked" },
      },
      {
        op: "withdraw",
        caller: "A",
        expect: { x: "withdrawn", displayX: null, m: "15" },
      },
      {
        op: "read",
        caller: "B",
        rows: [{ ...keyed, revision: "11", owner: "team" }],
        expect: { x: "withheld", m: "15" },
      },
      {
        op: "read",
        caller: "B",
        rows: [{ ...x15, owner: "team" }],
        expect: { x: "present", n: "15", m: "15", info: 1 },
      },
      {
        op: "read",
        caller: "B",
        rows: [{ ...missing, owner: "team" }],
        expect: { x: "withheld", n: "15", nextDial: "hybrid" },
      },
    ],
  },
  {
    name: "failed changed static key save then completion",
    steps: [
      { op: "read", caller: "A", rows: [x7Null] },
      {
        op: "read",
        caller: "A",
        rows: [missing],
        save: "fail",
        expect: { x: "save-failed", diskN: "7", m: "15", info: 0 },
      },
      {
        op: "read",
        caller: "B",
        rows: [x15],
        expect: { x: "present", diskN: "15", n: "15", info: 1 },
      },
    ],
  },
  {
    name: "first K remains eligible on save failure",
    steps: [
      { op: "read", caller: "A", rows: [x7Null] },
      { op: "attach", caller: "A" },
      {
        ...seed,
        save: "fail",
        expect: {
          x: "present",
          accepted: x7,
          attachedSurvives: true,
          nextDial: "hybrid",
          info: 0,
        },
      },
      { ...seed, expect: { ...seed.expect, diskN: "7", diskK: "K1" } },
      {
        op: "read",
        caller: "A",
        rows: [x7Null],
        expect: { x: "withheld", accepted: x7, diskN: "7", info: 0 },
      },
    ],
  },
  {
    name: "superseded after dispatch of strict save",
    steps: [
      seed,
      issueA,
      { ...first15, pause: "sync", expect: { m: "15" } },
      refresh,
      {
        op: "settle",
        request: "a",
        expect: { outcome: "discarded", diskN: "15", info: 1 },
      },
      { op: "restart", caller: "A" },
      {
        op: "read",
        caller: "A",
        rows: [x15],
        expect: { x: "present", n: "15", info: 1 },
      },
    ],
  },
  {
    name: "unproven empty response",
    steps: [
      seed,
      {
        op: "read",
        caller: "A",
        rows: [],
        coverage: "unknown",
        expect: {
          x: "unknown-coverage",
          complete: false,
          removals: 0,
          displayX: "7",
          absenceSamples: 0,
        },
      },
    ],
  },
  {
    name: "clean removal cannot be reversed by regression",
    steps: [
      { op: "read", caller: "A", rows: [{ ...keyed, revision: "12" }] },
      {
        op: "read",
        caller: "A",
        rows: [],
        expect: { x: "absent", m: "12", removals: 1 },
      },
      { ...seed, expect: { x: "withheld", m: "12", displayX: null } },
    ],
  },
  {
    name: "revoked authority cannot leave a hint",
    steps: [
      { op: "read", caller: "A", rows: [x15] },
      issueA,
      { op: "withdraw", caller: "A" },
      { op: "regrant-identical", caller: "A" },
      {
        op: "answer",
        request: "a",
        rows: [{ ...x19, revision: "25" }],
        expect: {
          outcome: "discarded",
          m: "15",
          corrections: 0,
          displayX: null,
        },
      },
      {
        op: "read",
        caller: "B",
        rows: [{ ...keyed, revision: "11" }],
        expect: { x: "withheld", m: "15" },
      },
    ],
  },
  {
    name: "listener revokes and reenters",
    steps: [
      {
        op: "first-listener",
        action: "withdraw-and-regrant",
        nested: [{ ...keyed, revision: "11" }],
      },
      {
        op: "read",
        caller: "A",
        rows: [x10],
        expect: { secondListener: ["11"], m: "11" },
      },
    ],
  },
  {
    name: "eviction alone preserves delivery",
    steps: [
      { op: "first-listener", action: "evict", nested: [] },
      {
        op: "read",
        caller: "A",
        rows: [x10],
        expect: { secondListener: ["10"], m: "10" },
      },
    ],
  },
  {
    name: "hung request cannot delay independent deadline",
    steps: [
      { ...issueA, budgetMs: 1000 },
      { ...issueB, budgetMs: 50 },
      second19,
      {
        op: "fail",
        request: "a",
        cause: "timeout",
        expect: { outcome: "timeout", n: "19" },
      },
    ],
  },
  {
    name: "failed successor keeps its cause",
    steps: [
      seed,
      issueA,
      refresh,
      {
        op: "fail",
        request: "b",
        cause: "network",
        expect: { outcome: "network", displayX: "7" },
      },
      hint,
      { op: "lookup", caller: "A", expect: { m: "7", corrections: 1 } },
    ],
  },
  {
    name: "whole envelope failure",
    steps: [
      seed,
      {
        op: "read",
        caller: "A",
        rows: [x15, y11],
        malformedEnvelope: true,
        expect: { outcome: "invalid-envelope", n: "7", m: "7", info: 0 },
      },
    ],
  },
  ...(["during", "after"] as const).map((timing): Scenario => {
    const late: Step = {
      op: "answer",
      request: "a",
      rows: [{ ...x19, revision: "23" }],
      expect: { outcome: "discarded", corrections: 1 },
    };
    const checked: Step = { ...first15, request: "c" };
    return {
      name: "higher hint " + timing + " correction",
      steps: [
        { op: "read", caller: "A", rows: [x15] },
        issueA,
        refresh,
        {
          op: "answer",
          request: "b",
          rows: [{ ...x15, s: "S1" }],
          expect: { x: "conflict" },
        },
        { op: "check", request: "c", caller: "A" },
        ...(timing === "during" ? [late, checked] : [checked, late]),
        {
          op: "lookup",
          caller: "A",
          expect: { m: "15", corrections: 1, freshRequired: true },
        },
        {
          op: "read",
          caller: "A",
          rows: [{ ...x19, revision: "23" }],
          expect: { n: "23", m: "23", freshRequired: false },
        },
      ],
    };
  }),
  ...[true, false].flatMap((first): Scenario[] => {
    const order = first ? "earlier request first" : "later request first";
    const c15 = first ? [designated15, excluded19] : [excluded19, designated15];
    const remove = first ? [omitted, excluded19] : [excluded19, omitted];
    const fullHint: Step = { ...hint, rows: [x15] };
    const lower: Step = {
      op: "answer",
      request: "b",
      rows: [{ ...x7, revision: "11" }],
      expect: { x: "withheld", n: "7", m: "15" },
    };
    const sameCaller = first ? [hint, current15] : [current15, hint];
    return [
      {
        name: "unmet K completion hint, " + order,
        steps: [
          seed,
          pending,
          issueA,
          refresh,
          ...(first ? [fullHint, lower] : [lower, fullHint]),
          {
            op: "lookup",
            caller: "A",
            expect: { m: "15", n: "7", corrections: 1 },
          },
          { op: "check", request: "c", caller: "A" },
          { ...first15, request: "c" },
        ],
      },
      {
        name: "superseded higher hint, " + order,
        steps: [
          issueA,
          refresh,
          ...sameCaller,
          {
            op: "lookup",
            caller: "A",
            expect: { n: "15", m: "15", corrections: 1 },
          },
          { op: "check", request: "c", caller: "A" },
          {
            ...second19,
            request: "c",
            expect: { x: "present", n: "19", corrections: 1 },
          },
        ],
      },
      {
        name: "designated owner 15 excludes 19, " + order,
        steps: [
          ...dispute,
          ...c15,
          {
            op: "cache-replay",
            caller: "B",
            expect: {
              x: "excluded",
              complete: false,
              n: "15",
              m: "15",
              ownerChanges: 1,
              absenceSamples: 0,
            },
          },
        ],
      },
      {
        name: "designated omission excludes earlier and later reads, " + order,
        steps: [
          ...dispute,
          ...remove,
          { ...excluded19, request: "a" },
          {
            op: "cache-replay",
            caller: "B",
            expect: {
              x: "excluded",
              complete: false,
              m: "7",
              removals: 1,
              absenceSamples: 1,
            },
          },
        ],
      },
      ...(["s", "k"] as const).map((field): Scenario => {
        const other: Row =
          field === "s" ? { ...x15, s: "S1" } : { ...x15, k: "K1" };
        const winning = first ? x15 : other;
        const losing = first ? other : x15;
        return {
          name: "conflicting first " + field + ", " + order,
          steps: [
            issueA,
            issueB,
            {
              op: "answer",
              request: first ? "a" : "b",
              rows: [winning],
              expect: { x: "present", accepted: winning },
            },
            {
              op: "answer",
              request: first ? "b" : "a",
              rows: [losing],
              expect: {
                x: "conflict",
                accepted: winning,
                corrections: 1,
                info: 0,
              },
            },
          ],
        };
      }),
    ];
  }),
  ...(["absent", "present"] as const).map((y): Scenario => {
    const check: Check = {
      x: "withheld",
      y,
      ...(y === "present" ? { yRevision: "11" } : {}),
      displayX: "10",
      complete: false,
      localUnchanged: true,
      n: "10",
      removals: y === "absent" ? 1 : 0,
    };
    return {
      name: "local twin, X withheld and Y " + y,
      steps: [
        { op: "read", caller: "A", rows: [x10, y10] },
        { op: "add-local-twin", caller: "A" },
        { op: "renew", caller: "A" },
        {
          op: "read",
          caller: "A",
          rows: [
            { ...keyed, revision: "9" },
            ...(y === "present" ? [y11] : []),
          ],
          expect: check,
        },
        { op: "cache-replay", caller: "A", expect: check },
      ],
    };
  }),
  ...(
    [
      ["invalid S", [{ ...x15, s: "invalid" }]],
      ["invalid K", [{ ...x15, k: "invalid" }]],
      ["omitted K", [{ id: "X", revision: "15", s: "S2" }]],
      ["duplicate", [x15, x19]],
      ["claim only", [{ ...x15, owner: "claim-only" }]],
      ...["", "01", "-1", " 9", "1.0", "9223372036854775808"].map(
        (revision): [string, Row[]] => [
          "invalid revision " + JSON.stringify(revision),
          [{ ...x15, revision }],
        ],
      ),
    ] satisfies [string, Row[]][]
  ).map(([name, rows]): Scenario => ({
    name,
    steps: [
      seed,
      {
        op: "read",
        caller: "A",
        rows: [...rows, y11],
        expect: {
          x: "withheld",
          y: "present",
          n: "7",
          m: "7",
          complete: false,
          info: 0,
        },
      },
    ],
  })),
];

/**
 * Count xTransitions from the registration observer after seed. Use the
 * seed to prime a checked base. An unspecified method follows the adapter's
 * normal policy. A specified GET must bypass the available check, including
 * on corrections. A specified POST must actually check a base.
 * Check the named outcome on transport failure or at the original deadline.
 * A failure names the last ordinary result. A reserved publication cannot
 * erase it. Check both the retained failure and the live status where exposed.
 * Reentry starts a superseding inventory refresh at the first listener.
 * Check before/after and the next listener synchronously, then await nested.
 * Bind these events to real reads in one coherent population. Swap physical
 * IDs on a second pass. Actions have independent identities. Inventory shares
 * one cache and listener. Only supersedes retires an outstanding refresh.
 * A reservation is independent of an overlapping inventory demand. It names
 * the disputed IDs (and any indicated unseen complement) at dispatch.
 * "check" consumes the automatic GET already sent by the inventory.
 *
 * Give every response a distinct time and each row its request label. From
 * checks label, owner and original time, even on a display-only hold. Never
 * fill a receipt from the current cache. Publication and replay inspect the
 * published view, independently of the samples delivered by that read.
 * Save the answer, synchronous callback and cached view separately. For
 * yDisplayUnchanged capture display presence, label, owner and time by value
 * on each at delivery. Compare that same source on replay under continuous
 * access. An unresolved display must stay unresolved. A withdrawn lookup
 * must hide both the row and its display.
 * Check publication inside the callback, and inspect saved objects again
 * after later events. "unusable" allows neither admission nor proof of absence.
 * Access and current use refer to the original handle even after displacement.
 * Retain it at delivery. An excluded receipt cannot supply even a label.
 * Count owner changes across both IDs. Never derive samples from expected
 * rows. Distinguish the same cached observation from a fresh delivery.
 * Count effective changes, genuine absences by logical ID and inventory
 * observations of Y11 since seed, including those made during replay. The
 * expected count must not increase on replay. Check calls at transport entry.
 * For every POST verify the actual outbound digest against the intact,
 * eligible full body held for the same credentials and includes. The host
 * automatically offers its latest such body. A per-request client can keep
 * just seed. On required checks, base names the client's body. The host uses
 * scopeBase when supplied, otherwise base. Neither a partial answer nor a
 * union of answers can supply a base.
 */
type Demand = "inventory" | "action" | "check";
type SlotCheck =
  | "present"
  | "absent"
  | "withdrawn"
  | "withheld"
  | "unusable"
  | "excluded"
  | "unknown-coverage"
  | "disputed";
type Observation = {
  x?: SlotCheck;
  y?: SlotCheck;
  xFrom?: string;
  yFrom?: string;
  yDisplayUnchanged?: true;
  xAccess?: boolean;
  yAccess?: boolean;
  xCurrent?: boolean;
  yCurrent?: boolean;
  owner?: "personal" | "team";
  n?: string;
  m?: string;
  yRevision?: string;
  yFloor?: string;
  complete?: boolean;
  enumerateFrom?: string;
  absenceSamples?: { X: number; Y: number };
  y11Samples?: number;
  ownerChanges?: number;
  xTransitions?: number;
  corrections?: number;
  calls?: number;
  info?: number;
  pending?: string;
  failure?: string;
  outcome?: "discarded";
};
type Issue = {
  op: "issue";
  request: string;
  demand: Demand;
  supersedes?: string;
  reserve?: readonly ("X" | "Y")[];
  budgetMs?: number;
  method?: "GET" | "POST";
  base?: string;
  scopeBase?: string;
};
type RuleEvent =
  | Issue
  | {
      op: "answer";
      request: string;
      rows: readonly Row[];
      expect?: Observation;
      publication?: Observation;
    }
  | { op: "fail"; request: string; outcome: "network"; calls: number }
  | {
      op: "expire";
      request: string;
      outcome: "timeout";
      deadlineMs: number;
      calls: number;
    }
  | {
      op: "inspect";
      source: "receipt" | "callback" | "saved-cache";
      request: string;
      expect: Observation;
    }
  | { op: "inspect"; source: "cache"; expect: Observation }
  | { op: "withdraw"; calls: number; discard?: readonly string[] }
  | {
      op: "reenter";
      request: string;
      rows: readonly Row[];
      before: Observation;
      after: Observation;
      nextListener: Observation;
      prior: string;
      fenced: Observation;
    };
type Schedule = { name: string; events: readonly RuleEvent[] };
const y7: Row = { ...x7, id: "Y" };
const y8: Row = { ...y7, revision: "8" };
const y12: Row = { ...y7, revision: "12" };
const team7: Row = { ...x7, owner: "team" };
const x11: Row = { ...x10, revision: "11" };
const startA: Issue = { op: "issue", request: "A", demand: "action" };
const refreshA: Issue = { ...startA, demand: "inventory" };
const startB: Issue = { ...refreshA, request: "B" };
const supersedingB: Issue = { ...startB, supersedes: "A" };
const checkC: Issue = {
  op: "issue",
  request: "C",
  demand: "check",
  method: "GET",
};
const reserveC: Issue = {
  ...checkC,
  demand: "inventory",
  reserve: ["X"],
  budgetMs: 500,
};
const startD: Issue = { ...refreshA, request: "D" };
const beginSeed: Issue = { ...refreshA, request: "seed" };
const noneAbsent = { X: 0, Y: 0 };
const intact: Observation = {
  x: "present",
  y: "present",
  xFrom: "seed",
  yFrom: "seed",
  complete: true,
  enumerateFrom: "seed",
};
const seedBoth: RuleEvent[] = [
  beginSeed,
  {
    op: "answer",
    request: "seed",
    rows: [x7, y7],
    expect: intact,
    publication: intact,
  },
];
const reserveX: RuleEvent[] = [
  ...seedBoth,
  startA,
  { ...startB, demand: "action" },
  {
    op: "answer",
    request: "B",
    rows: [y8],
    expect: {
      x: "unknown-coverage",
      y: "present",
      yFrom: "B",
      complete: false,
    },
  },
  reserveC,
];
const neighbour: Observation = {
  y: "present",
  yFrom: "D",
  yRevision: "11",
  complete: false,
};
const excluded: Observation = { ...neighbour, x: "excluded" };
const probeBase: Issue = {
  ...refreshA,
  request: "probe",
  method: "POST",
  base: "seed",
};
function receipt(request: string, expect: Observation): RuleEvent {
  return { op: "inspect", source: "receipt", request, expect };
}
function replay(request: string, expect: Observation): RuleEvent[] {
  return [
    { op: "inspect", source: "callback", request, expect },
    { op: "inspect", source: "saved-cache", request, expect },
  ];
}
function cache(expect: Observation): RuleEvent {
  return { op: "inspect", source: "cache", expect };
}
function fail(request: string, calls: number): RuleEvent {
  return { op: "fail", request, outcome: "network", calls };
}

const lostAccess: Observation = {
  x: "withdrawn",
  xAccess: false,
  xCurrent: false,
};
const lossCases: Schedule[] = (
  ["continuous", "removed", "regranted", "round trip", "unseen"] as const
).flatMap((loss) =>
  [false, true].map((refresh): Schedule => {
    const gone = loss === "removed";
    const continuous = loss === "continuous";
    const transfer = loss === "round trip";
    const unseen = loss === "unseen";
    const prior: Observation = unseen
      ? { x: "unknown-coverage", yCurrent: true }
      : { x: "present", xAccess: true, xCurrent: true };
    const broken: Observation = transfer
      ? { x: "present", owner: "team", xFrom: "break", ownerChanges: 1 }
      : { x: "absent" };
    const returned: Observation = {
      x: "present",
      owner: "personal",
      xFrom: "return",
      n: "10",
      m: "10",
      ownerChanges: transfer ? 2 : 0,
    };
    const floor = gone ? "7" : continuous && !refresh ? "19" : "10";
    const corrections = refresh && continuous ? 1 : 0;
    const beforeA = unseen ? 6 : gone || continuous ? 4 : 5;
    const disposition: Observation = {
      n: floor,
      m: floor,
      info: floor === "19" ? 1 : 0,
      corrections,
      calls: beforeA + corrections,
    };
    return {
      name:
        loss +
        (refresh
          ? " before a late refresh hint"
          : " before an independent answer"),
      events: [
        beginSeed,
        { op: "answer", request: "seed", rows: unseen ? [y7] : [x7, y7] },
        ...(unseen ? [{ ...startA, request: "prior" }] : []),
        refresh ? refreshA : startA,
        refresh ? supersedingB : startB,
        fail("B", unseen ? 4 : 3),
        receipt("seed", unseen ? { yCurrent: true } : prior),
        ...(unseen
          ? ([
              { op: "answer", request: "prior", rows: [y7], expect: prior },
            ] satisfies RuleEvent[])
          : []),
        ...(!continuous
          ? ([
              { ...refreshA, request: "break" },
              {
                op: "answer",
                request: "break",
                rows: transfer ? [team7, y7] : [y7],
                expect: broken,
                publication: broken,
              },
              receipt(
                unseen ? "prior" : "seed",
                unseen ? { x: "unusable" } : lostAccess,
              ),
            ] satisfies RuleEvent[])
          : []),
        ...(!gone
          ? ([
              { ...refreshA, request: "return" },
              {
                op: "answer",
                request: "return",
                rows: [x10, y7],
                expect: returned,
                publication: returned,
              },
              receipt(
                unseen ? "prior" : "seed",
                unseen
                  ? { x: "unusable" }
                  : continuous
                    ? { xAccess: true, xCurrent: false }
                    : lostAccess,
              ),
              ...(transfer ? [receipt("break", lostAccess)] : []),
            ] satisfies RuleEvent[])
          : []),
        {
          op: "answer",
          request: "A",
          rows: [x19, refresh ? y7 : y11],
          expect: refresh
            ? { outcome: "discarded" }
            : {
                x: continuous ? "present" : "unusable",
                ...(continuous ? { xFrom: "A" } : {}),
                y: "present",
                yRevision: "11",
                yFrom: "A",
              },
        },
        cache({
          ...disposition,
          xTransitions: gone ? 0 : continuous && !refresh ? 2 : 1,
        }),
        ...(corrections ? [checkC, fail("C", beforeA + 1)] : []),
        {
          ...probeBase,
          request: "next",
          scopeBase: gone ? "break" : "return",
        },
        fail("next", beforeA + corrections + 1),
      ],
    };
  }),
);
const partitionCases: Schedule[] = ["C first", "D first"].flatMap((order) => {
  const first = order === "C first";
  const cases: Schedule[] = [];
  for (const x of [x15, undefined, team7]) {
    const transfer = x === team7;
    const decision: Observation = x
      ? {
          x: "present",
          xFrom: "C",
          owner: transfer ? "team" : "personal",
          m: x.revision,
          n: x.revision,
          ownerChanges: transfer ? 1 : 0,
          absenceSamples: noneAbsent,
        }
      : { x: "absent", m: "7", n: "7", absenceSamples: { X: 1, Y: 0 } };
    for (const y of transfer
      ? [undefined]
      : [undefined, { ...y8, s: "invalid" } as const, y8]) {
      for (const other of transfer ? [x7] : [undefined, x7, x19]) {
        const earnsY = y === y8 && first;
        const cY: Observation = earnsY
          ? { y: "present", yFrom: "C", yRevision: "8" }
          : { y: "unusable" };
        const retainedY: Observation = earnsY
          ? { y: "withheld", yFrom: "C", yAccess: true, yCurrent: false }
          : { y: "unusable", yDisplayUnchanged: true };
        const cReceipt: Observation = { ...decision, ...cY, complete: false };
        const cLive: Observation = {
          ...decision,
          ...(first ? { y: "unusable" as const } : neighbour),
          complete: false,
          y11Samples: first ? 0 : 1,
        };
        const dLive: Observation = {
          ...(first
            ? decision
            : { x: "unusable" as const, absenceSamples: noneAbsent }),
          ...neighbour,
          y11Samples: 1,
        };
        const done: Observation = { ...decision, ...neighbour, y11Samples: 1 };
        const c: RuleEvent = {
          op: "answer",
          request: "C",
          rows: [...(x ? [x] : []), ...(y ? [y] : [])],
          expect: cReceipt,
          publication: cLive,
        };
        const d: RuleEvent = {
          op: "answer",
          request: "D",
          rows: [...(other ? [other] : []), y11],
          expect: excluded,
          publication: dLive,
        };
        cases.push({
          name: [
            order,
            transfer ? "transfer" : x ? "replace" : "remove",
            y?.s ?? "omit Y",
            other?.revision ?? "omit X",
          ].join(" / "),
          events: [
            ...reserveX,
            startD,
            ...(first ? [c, d] : [d, c]),
            receipt("C", { ...decision, ...retainedY, complete: false }),
            receipt("D", excluded),
            receipt("seed", {
              ...(x === x15 ? { xCurrent: false, xAccess: true } : lostAccess),
              complete: false,
            }),
            cache(done),
            ...replay("C", {
              ...cLive,
              yDisplayUnchanged: true,
              y11Samples: 1,
            }),
            ...replay("D", {
              ...dLive,
              absenceSamples: decision.absenceSamples,
            }),
            {
              op: "answer",
              request: "A",
              rows: [x19, y7],
              expect: { x: "excluded", complete: false },
            },
            cache({ ...done, corrections: 0, calls: 5 }),
          ],
        });
      }
    }
  }
  return cases;
});

const higher: Observation = {
  x: "present",
  xFrom: "C",
  y: "present",
  yFrom: "C",
  yRevision: "12",
  yFloor: "12",
  complete: false,
};
const kept: Observation = {
  x: "present",
  xFrom: "C",
  y: "withheld",
  yFrom: "D",
  yFloor: "12",
  complete: false,
};

const held: Observation = { x: "withheld", xFrom: "seed", complete: false };
const next: Observation = { x: "present", xFrom: "B", m: "11", n: "11" };
const unknown: Observation = { x: "unusable", complete: false };
const revoked: Observation = { x: "withdrawn" };
const callbackA: Observation = {
  x: "present",
  xFrom: "A",
  y: "present",
  yFrom: "A",
};
const fenced: Observation = {
  xCurrent: false,
  yCurrent: false,
  xAccess: true,
  yAccess: true,
  complete: false,
};
export const hostDirectoryRuleCases: readonly Schedule[] = [
  ...lossCases,
  {
    name: "removed before an independent answer with a superseded poll",
    events: [
      ...seedBoth,
      startA,
      { ...startB, request: "P1" },
      { ...startB, request: "P2", supersedes: "P1" },
      {
        op: "answer",
        request: "P2",
        rows: [y7],
        expect: {
          x: "absent",
          y: "present",
          yFrom: "P2",
          corrections: 0,
          calls: 4,
        },
        publication: { x: "absent" },
      },
      receipt("seed", lostAccess),
      {
        op: "answer",
        request: "P1",
        rows: [x7, y7],
        expect: { outcome: "discarded" },
      },
      {
        op: "answer",
        request: "A",
        rows: [x19, y11],
        expect: { x: "unusable", y: "present", yFrom: "A" },
      },
      cache({ x: "absent", n: "7", m: "7", corrections: 0, calls: 4 }),
      { ...refreshA, request: "return" },
      {
        op: "answer",
        request: "return",
        rows: [x10, y11],
        expect: {
          x: "present",
          xFrom: "return",
          n: "10",
          corrections: 0,
          calls: 5,
        },
        publication: { x: "present", xFrom: "return" },
      },
    ],
  },
  ...partitionCases,
  {
    name: "a higher independent Y fences D but never replaces D's display",
    events: [
      ...reserveX,
      startD,
      { op: "answer", request: "D", rows: [x19, y11], expect: excluded },
      {
        op: "answer",
        request: "C",
        rows: [x15, y12],
        expect: higher,
        publication: kept,
      },
      receipt("D", {
        x: "excluded",
        yCurrent: false,
        yAccess: true,
        yFrom: "D",
      }),
      cache(kept),
      fail("A", 5),
    ],
  },
  {
    name: "D's failure survives a late reserved decision and a higher Y",
    events: [
      ...reserveX,
      startD,
      fail("D", 5),
      { op: "answer", request: "C", rows: [x15, y12], expect: higher },
      cache({
        x: "present",
        xFrom: "C",
        y: "unusable",
        yFloor: "12",
        failure: "D",
        complete: false,
      }),
      fail("A", 5),
    ],
  },
  ...(["fail", "expire"] as const).flatMap((op) =>
    [false, true].map((owner): Schedule => {
      const unknownY: Observation = {
        x: "present",
        xFrom: "E",
        y: owner ? "disputed" : "unknown-coverage",
        complete: false,
        absenceSamples: noneAbsent,
        ownerChanges: 0,
        corrections: 0,
      };
      return {
        name:
          op +
          " C then settle only X while D contests " +
          (owner ? "the owner of Y" : "omitted Y"),
        events: [
          ...reserveX,
          { ...startD, demand: "action" },
          op === "fail"
            ? fail("C", 5)
            : {
                op: "expire",
                request: "C",
                outcome: "timeout",
                deadlineMs: 500,
                calls: 5,
              },
          { ...refreshA, request: "E", method: "GET", reserve: ["X"] },
          {
            op: "answer",
            request: "E",
            rows: owner ? [x15, { ...y8, owner: "team" }] : [x15],
            expect: unknownY,
            publication: unknownY,
          },
          receipt("B", { yAccess: true, yCurrent: false }),
          cache({ ...unknownY, calls: 6 }),
          { op: "answer", request: "D", rows: [y11], expect: excluded },
          receipt("E", { ...unknownY, xCurrent: true }),
          receipt("D", { ...excluded, yCurrent: true }),
          cache({
            x: "present",
            xFrom: "E",
            y: "unusable",
            absenceSamples: noneAbsent,
            corrections: 0,
            calls: 6,
          }),
          fail("A", 6),
        ],
      };
    }),
  ),
  ...[keyed, { ...x7, revision: "9" }].map((weak): Schedule => ({
    name:
      "held display at " +
      (weak.revision ?? "legacy") +
      " never learns a later observation",
    events: [
      beginSeed,
      { op: "answer", request: "seed", rows: [x10] },
      refreshA,
      {
        op: "answer",
        request: "A",
        rows: [weak],
        expect: held,
        publication: held,
      },
      cache(held),
      receipt("seed", { x: "present", xCurrent: true, xFrom: "seed" }),
      startB,
      {
        op: "answer",
        request: "B",
        rows: [x11],
        expect: next,
        publication: next,
      },
      cache(next),
      receipt("seed", { xCurrent: false, xAccess: true }),
      ...replay("A", held),
      receipt("A", held),
      startD,
      { op: "answer", request: "D", rows: [], expect: { x: "absent" } },
      ...replay("A", revoked),
      receipt("A", revoked),
      receipt("B", { x: "withdrawn", xAccess: false }),
      { ...refreshA, request: "again" },
      {
        op: "answer",
        request: "again",
        rows: [x11],
        expect: { x: "present", xFrom: "again", xCurrent: true },
      },
      ...replay("A", revoked),
      receipt("A", revoked),
      receipt("B", { x: "withdrawn", xAccess: false }),
    ],
  })),
  {
    name: "a reserved negative expires and an unknown never becomes proof",
    events: [
      ...reserveX,
      {
        op: "answer",
        request: "C",
        rows: [y8],
        expect: { x: "absent" },
        publication: { x: "absent" },
      },
      receipt("B", unknown),
      { ...refreshA, request: "return" },
      {
        op: "answer",
        request: "return",
        rows: [x10, y8],
        expect: { x: "present", xFrom: "return", xCurrent: true },
      },
      receipt("B", unknown),
      receipt("C", unknown),
      ...replay("C", unknown),
      fail("A", 5),
    ],
  },
  {
    name: "reentry cannot extend a published observation",
    events: [
      ...seedBoth,
      refreshA,
      {
        op: "reenter",
        request: "nested",
        rows: [x15, y11],
        before: callbackA,
        after: callbackA,
        nextListener: callbackA,
        prior: "seed",
        fenced,
      },
      {
        op: "answer",
        request: "A",
        rows: [x10, y8],
        expect: { outcome: "discarded" },
      },
      ...replay("A", {
        ...fenced,
        x: "withheld",
        y: "withheld",
        xFrom: "A",
        yFrom: "A",
      }),
      cache({
        x: "present",
        xFrom: "nested",
        yFrom: "nested",
        yRevision: "11",
      }),
    ],
  },
  ...(["during", "after", "control"] as const).map((when): Schedule => {
    const late: RuleEvent = {
      op: "answer",
      request: "A",
      rows: [when === "control" ? x15 : x19],
      expect: { outcome: "discarded" },
    };
    const checked: RuleEvent = { op: "answer", request: "C", rows: [x15] };
    return {
      name: "conditional base and late hint / " + when,
      events: [
        beginSeed,
        { op: "answer", request: "seed", rows: [x15] },
        refreshA,
        supersedingB,
        { op: "answer", request: "B", rows: [{ ...x15, s: "S1" }] },
        checkC,
        ...(when === "during" ? [late, checked] : [checked, late]),
        when === "control"
          ? { ...probeBase, request: "D", scopeBase: "C" }
          : { ...startD, method: "GET" },
        fail("D", 5),
        cache({ calls: 5, corrections: 1, m: "15" }),
        { op: "withdraw", calls: 5 },
      ],
    };
  }),
  {
    name: "the older action expires on its own deadline",
    events: [
      ...seedBoth,
      { ...startA, budgetMs: 50 },
      startB,
      {
        op: "answer",
        request: "B",
        rows: [x10, y11],
        expect: { x: "present", yRevision: "11", pending: "A", calls: 3 },
      },
      {
        op: "expire",
        request: "A",
        outcome: "timeout",
        deadlineMs: 50,
        calls: 3,
      },
      cache({ xFrom: "B", yFrom: "B", corrections: 0 }),
    ],
  },
  ...[true, false].map((first): Schedule => {
    const a: RuleEvent = {
      op: "answer",
      request: "A",
      rows: [x19, y7],
      expect: { x: "present", xFrom: "A", m: "19" },
    };
    const b: RuleEvent = {
      op: "answer",
      request: "B",
      rows: [x15, y7],
      expect: first
        ? { x: "withheld", m: "19" }
        : { x: "present", xFrom: "B", m: "15" },
    };
    return {
      name:
        "independent same-owner 19 and 15 / " +
        (first ? "19 first" : "15 first"),
      events: [
        ...seedBoth,
        startA,
        startB,
        ...(first ? [a, b] : [b, a]),
        receipt("A", { xCurrent: true, xFrom: "A", m: "19", n: "19" }),
        receipt("B", {
          x: "withheld",
          ...(!first ? { xCurrent: false, xAccess: true } : {}),
        }),
        receipt("seed", { xAccess: true, xCurrent: false }),
        cache({ calls: 3, corrections: 0 }),
      ],
    };
  }),
  ...[false, true].map((change): Schedule => ({
    name:
      "a same-access admission vetoes an earlier " +
      (change ? "transfer" : "negative"),
    events: [
      ...seedBoth,
      startA,
      startB,
      fail("B", 3),
      { ...refreshA, request: "later" },
      {
        op: "answer",
        request: "A",
        rows: [x10, y7],
        expect: { x: "present", xFrom: "A" },
      },
      {
        op: "answer",
        request: "later",
        rows: change ? [{ ...x10, owner: "team" }, y7] : [y7],
        expect: {
          x: "unusable",
          complete: false,
          absenceSamples: noneAbsent,
          ownerChanges: 0,
        },
      },
      receipt("A", {
        xCurrent: true,
        xAccess: true,
        owner: "personal",
        m: "10",
      }),
    ],
  })),
  {
    name: "a failed check retains the newer unresolved complement for unseen Y",
    events: [
      beginSeed,
      { op: "answer", request: "seed", rows: [x7] },
      startA,
      { ...startB, demand: "action" },
      // The rejected Y is in B's raw set. Only D disputes its absence.
      {
        op: "answer",
        request: "B",
        rows: [{ ...y7, s: "invalid" }],
        expect: { x: "unknown-coverage", y: "withheld" },
      },
      reserveC,
      startD,
      {
        op: "answer",
        request: "D",
        rows: [x19],
        expect: { x: "excluded", y: "unknown-coverage" },
      },
      fail("C", 5),
      { ...refreshA, request: "E", reserve: ["X", "Y"], method: "GET" },
      { ...startA, request: "F" },
      {
        op: "answer",
        request: "F",
        rows: [y11],
        expect: { y: "excluded", complete: false },
      },
      {
        op: "answer",
        request: "E",
        rows: [x15],
        expect: { x: "present", y: "absent" },
      },
      receipt("F", { y: "excluded" }),
      fail("A", 7),
    ],
  },
  {
    name: "an intact conditional base survives two partial answers",
    events: [
      ...reserveX,
      { ...probeBase, request: "D" },
      { op: "answer", request: "D", rows: [x7, y11], expect: excluded },
      {
        op: "answer",
        request: "C",
        rows: [x15, y8],
        expect: { x: "present", y: "unusable", complete: false },
      },
      cache({ ...neighbour, xFrom: "C" }),
      fail("A", 5),
      probeBase,
      fail("probe", 6),
    ],
  },
  {
    name: "a fresh read reopens a removed host while a captured exclusion survives",
    events: [
      ...reserveX,
      { ...startD, demand: "action" },
      { op: "answer", request: "C", rows: [y8], expect: { x: "absent" } },
      { ...refreshA, request: "fresh" },
      {
        op: "answer",
        request: "fresh",
        rows: [x15, y8],
        expect: { x: "present", xFrom: "fresh" },
      },
      { op: "answer", request: "D", rows: [x19, y11], expect: excluded },
      receipt("fresh", { xCurrent: true, m: "15" }),
      fail("A", 6),
    ],
  },
  {
    name: "withdrawal during a reservation ends every outstanding demand",
    events: [
      ...reserveX,
      startD,
      { op: "withdraw", calls: 5, discard: ["A", "C", "D"] },
      receipt("seed", {
        xAccess: false,
        yAccess: false,
        complete: false,
        calls: 5,
      }),
      cache({ x: "withdrawn", y: "withdrawn", m: "7", calls: 5 }),
    ],
  },
];

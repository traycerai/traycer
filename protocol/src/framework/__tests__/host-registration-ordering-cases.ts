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
 * One coherent population. Inventory requests share ONE cache and listener.
 * Independent actions have distinct caller identities. "check" consumes the
 * inventory's already dispatched correction. Label each row by request and
 * give each answer a distinct observation time. An inspection of a callback
 * checks the saved publication, and cache inspects the latest live view.
 * Count absence samples only for genuine decisions on X. "unusable" permits
 * neither a present admission nor actionable absence. Reenter at the first
 * listener, before returning, with the named nested inventory read. For the
 * conditional traces seed a reusable base and offer it to D only. Run with X and Y exchanged
 * too. The adapters bind HTTP, clocks, writer pauses and frozen decoders.
 */
type Demand = "inventory" | "action" | "check";
type Observation = {
  x?:
    | "present"
    | "absent"
    | "withdrawn"
    | "withheld"
    | "unusable"
    | "excluded"
    | "unknown-coverage";
  y?: "present" | "unknown-coverage";
  /** Request that supplied the label, owner AND original time. */
  xFrom?: string;
  yFrom?: string;
  owner?: "team" | "personal";
  n?: string;
  m?: string;
  yRevision?: string;
  complete?: boolean;
  absenceSamples?: number;
  ownerChanges?: number;
  corrections?: number;
  info?: number;
};
type RuleEvent =
  | {
      op: "issue";
      request: string;
      demand: Demand;
      budgetMs?: number;
      method?: "GET" | "POST";
    }
  | {
      op: "answer";
      request: string;
      rows: readonly Row[];
      expect?: Observation;
    }
  | { op: "fail" | "expire"; request: string }
  | {
      op: "inspect";
      source: "receipt" | "callback";
      request: string;
      expect: Observation;
    }
  | { op: "inspect"; source: "cache"; expect: Observation }
  | { op: "withdraw" }
  | { op: "reenter"; request: string; rows: readonly Row[] };
type Schedule = { name: string; events: readonly RuleEvent[] };
const y7: Row = { ...x7, id: "Y" };
const y8: Row = { ...y7, revision: "8" };
const team7: Row = { ...x7, owner: "team" };
const startA: RuleEvent = { op: "issue", request: "A", demand: "action" };
const refreshA: RuleEvent = { ...startA, demand: "inventory" };
const startB: RuleEvent = { ...refreshA, request: "B" };
const checkC: RuleEvent = {
  op: "issue",
  request: "C",
  demand: "check",
  method: "GET",
};
const startD: RuleEvent = { ...refreshA, request: "D" };
const beginSeed: RuleEvent = { ...refreshA, request: "seed" };
const seedBoth: RuleEvent[] = [
  beginSeed,
  { op: "answer", request: "seed", rows: [x7, y7] },
];
// B omits X during overlap. C reserves X, but has no special rights over Y.
const reserveX: RuleEvent[] = [
  ...seedBoth,
  startA,
  { ...startB, demand: "action" },
  {
    op: "answer",
    request: "B",
    rows: [y8],
    expect: { x: "unknown-coverage", complete: false },
  },
  { ...checkC, demand: "inventory", budgetMs: 500 },
];
const neighbour: Observation = {
  y: "present",
  yFrom: "D",
  yRevision: "11",
  complete: false,
};
const excluded: Observation = { ...neighbour, x: "excluded" };
const return10: RuleEvent[] = [
  { ...refreshA, request: "return" },
  { op: "answer", request: "return", rows: [x10, y7] },
];
const lossCases: Schedule[] = (
  ["continuous", "removed", "regranted", "round trip", "unseen"] as const
).flatMap((loss) =>
  [false, true].map((refresh): Schedule => {
    const gone = loss === "removed";
    const uninterrupted = loss === "continuous";
    const floor = gone ? "7" : uninterrupted && !refresh ? "19" : "10";
    const live: Observation = {
      m: floor,
      n: floor,
      info: floor === "19" ? 1 : 0,
      corrections: refresh && uninterrupted ? 1 : 0,
    };
    return {
      name:
        loss +
        (refresh
          ? " before a late refresh hint"
          : " before an independent answer"),
      events: [
        beginSeed,
        {
          op: "answer",
          request: "seed",
          rows: loss === "unseen" ? [y7] : [x7, y7],
        },
        refresh ? refreshA : startA,
        startB,
        { op: "fail", request: "B" },
        ...(!uninterrupted
          ? ([
              { ...refreshA, request: "break" },
              {
                op: "answer",
                request: "break",
                rows: loss === "round trip" ? [team7, y7] : [y7],
              },
            ] satisfies RuleEvent[])
          : []),
        ...(!gone ? return10 : []),
        // Only X can generate a hint in the superseded trace.
        {
          op: "answer",
          request: "A",
          rows: [x19, refresh ? y7 : y11],
          ...(!refresh
            ? {
                expect: {
                  x: uninterrupted ? "present" : "unusable",
                  y: "present",
                  yRevision: "11",
                } as const,
              }
            : {}),
        },
        { op: "inspect", source: "cache", expect: live },
        ...(refresh && uninterrupted
          ? [checkC, { op: "fail", request: "C" } satisfies RuleEvent]
          : []),
      ],
    };
  }),
);
const partitionCases: Schedule[] = ["C first", "D first"].flatMap((order) => {
  const disjoint = (c: RuleEvent, d: RuleEvent) =>
    order === "C first" ? [c, d] : [d, c];
  const cases: Schedule[] = [];
  for (const x of [x15, undefined]) {
    for (const y of [undefined, { ...y8, s: "invalid" } as const, y8]) {
      for (const other of [undefined, x7, x19]) {
        const decision: Observation = x
          ? { x: "present", xFrom: "C", m: "15", n: "15", absenceSamples: 0 }
          : { x: "absent", m: "7", n: "7", absenceSamples: 1 };
        cases.push({
          name: [
            order,
            x ? "replace" : "remove",
            y?.s ?? "omit Y",
            other?.revision ?? "omit X",
          ].join(" / "),
          events: [
            ...reserveX,
            startD,
            ...disjoint(
              {
                op: "answer",
                request: "C",
                rows: [...(x ? [x] : []), ...(y ? [y] : [])],
                expect: { ...decision, complete: false },
              },
              {
                op: "answer",
                request: "D",
                rows: [...(other ? [other] : []), y11],
                expect: excluded,
              },
            ),
            {
              op: "inspect",
              source: "receipt",
              request: "D",
              expect: excluded,
            },
            {
              op: "inspect",
              source: "callback",
              request: "C",
              expect: { complete: false },
            },
            {
              op: "inspect",
              source: "cache",
              expect: { ...decision, ...neighbour },
            },
            { op: "answer", request: "A", rows: [x19, y7] },
            {
              op: "inspect",
              source: "cache",
              expect: { ...decision, ...neighbour },
            },
          ],
        });
      }
    }
  }
  const transfer: Observation = {
    x: "present",
    xFrom: "C",
    owner: "team",
    m: "7",
    n: "7",
    ownerChanges: 1,
    absenceSamples: 0,
  };
  cases.push({
    name: "equal registration changes owner / " + order,
    events: [
      ...reserveX,
      startD,
      ...disjoint(
        { op: "answer", request: "C", rows: [team7], expect: transfer },
        { op: "answer", request: "D", rows: [x7, y11], expect: excluded },
      ),
      {
        op: "inspect",
        source: "receipt",
        request: "seed",
        expect: { x: "withdrawn" },
      },
      { op: "inspect", source: "cache", expect: { ...transfer, ...neighbour } },
      { op: "fail", request: "A" },
    ],
  });
  return cases;
});

export const hostDirectoryRuleCases: readonly Schedule[] = [
  ...lossCases,
  ...partitionCases,
  {
    name: "a designated read can still raise an independent neighbour's floor",
    events: [
      ...reserveX,
      startD,
      { op: "answer", request: "D", rows: [x19, y11], expect: excluded },
      {
        op: "answer",
        request: "C",
        rows: [x15, { ...y11, revision: "12" }],
        expect: {
          x: "present",
          y: "present",
          yRevision: "12",
          complete: false,
        },
      },
      {
        op: "inspect",
        source: "cache",
        expect: { xFrom: "C", yFrom: "C", yRevision: "12", complete: false },
      },
      { op: "fail", request: "A" },
    ],
  },
  ...(["fail", "expire"] as const).map((op): Schedule => ({
    name: op + " C then settle only reserved X with D pending",
    events: [
      ...reserveX,
      { ...startD, demand: "action" },
      { op, request: "C" },
      { ...refreshA, request: "E", method: "GET" },
      {
        op: "answer",
        request: "E",
        rows: [x15],
        expect: {
          x: "present",
          y: "unknown-coverage",
          complete: false,
          absenceSamples: 0,
        },
      },
      { op: "answer", request: "D", rows: [y11], expect: excluded },
      {
        op: "inspect",
        source: "receipt",
        request: "E",
        expect: { y: "unknown-coverage", complete: false },
      },
      { op: "fail", request: "A" },
    ],
  })),
  ...[keyed, { ...x7, revision: "9" }].map((weak): Schedule => {
    const held: Observation = { x: "withheld", xFrom: "seed", complete: false };
    return {
      name:
        "held display at " +
        (weak.revision ?? "legacy") +
        " never learns a later observation",
      events: [
        beginSeed,
        { op: "answer", request: "seed", rows: [x10] },
        refreshA,
        { op: "answer", request: "A", rows: [weak], expect: held },
        { op: "inspect", source: "cache", expect: held },
        {
          op: "inspect",
          source: "receipt",
          request: "seed",
          expect: { x: "present", xFrom: "seed" },
        },
        startB,
        { op: "answer", request: "B", rows: [{ ...x10, revision: "11" }] },
        { op: "inspect", source: "callback", request: "A", expect: held },
        { op: "inspect", source: "receipt", request: "A", expect: held },
        startD,
        { op: "answer", request: "D", rows: [] },
        { ...refreshA, request: "again" },
        { op: "answer", request: "again", rows: [{ ...x10, revision: "11" }] },
        {
          op: "inspect",
          source: "callback",
          request: "A",
          expect: { x: "withdrawn" },
        },
        {
          op: "inspect",
          source: "receipt",
          request: "A",
          expect: { x: "withdrawn" },
        },
      ],
    };
  }),
  {
    name: "a reserved negative expires and an unknown never becomes proof",
    events: [
      ...reserveX,
      { op: "answer", request: "C", rows: [y8], expect: { x: "absent" } },
      {
        op: "inspect",
        source: "receipt",
        request: "B",
        expect: { x: "unusable" },
      },
      ...return10,
      {
        op: "inspect",
        source: "receipt",
        request: "C",
        expect: { x: "unusable" },
      },
      {
        op: "inspect",
        source: "callback",
        request: "C",
        expect: { x: "unusable" },
      },
      { op: "fail", request: "A" },
    ],
  },
  {
    name: "reentry cannot extend a published observation",
    events: [
      ...seedBoth,
      refreshA,
      { op: "reenter", request: "nested", rows: [x15, y11] },
      { op: "answer", request: "A", rows: [x10, y8] },
      {
        op: "inspect",
        source: "callback",
        request: "A",
        expect: { x: "withheld", xFrom: "A" },
      },
      {
        op: "inspect",
        source: "cache",
        expect: { x: "present", xFrom: "nested", yRevision: "11" },
      },
    ],
  },
  // The matched control must prove that D can use the base before
  // the two unbased dispatches are evidence for the hint rule.
  ...(["during", "after", "control"] as const).map((when): Schedule => {
    const late: RuleEvent = {
      op: "answer",
      request: "A",
      rows: [when === "control" ? x15 : x19],
    };
    const checked: RuleEvent = { op: "answer", request: "C", rows: [x15] };
    return {
      name: "conditional base and late hint / " + when,
      events: [
        beginSeed,
        { op: "answer", request: "seed", rows: [x15] },
        refreshA,
        startB,
        { op: "answer", request: "B", rows: [{ ...x15, s: "S1" }] },
        checkC,
        ...(when === "during" ? [late, checked] : [checked, late]),
        { ...startD, method: when === "control" ? "POST" : "GET" },
        { op: "fail", request: "D" },
        { op: "inspect", source: "cache", expect: { corrections: 1, m: "15" } },
        { op: "withdraw" },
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
        expect: { x: "present", yRevision: "11" },
      },
      { op: "expire", request: "A" },
      {
        op: "inspect",
        source: "cache",
        expect: { xFrom: "B", yFrom: "B", corrections: 0 },
      },
    ],
  },
];

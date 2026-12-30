import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { describe, expect, it } from "vitest";
import {
  decideFirstSend,
  type FirstSend,
  type FirstSendIntent,
} from "../first-sandbox-send";

const intent: FirstSendIntent = {
  person: "person",
  payer: null,
  team: undefined,
  hostId: "guest",
  revision: 5,
  folder: 2,
  chosen: false,
  values: {
    selection: { harnessId: "codex", modelSlug: "luna", profileId: null },
    permission: "supervised",
    reasoning: "low",
    serviceTier: "",
    ultracode: false,
  },
};
const { values } = intent;
const settings = buildChatRunSettings(values);
const initial: FirstSend = {
  intent,
  settings,
  environment: undefined,
  profile: undefined,
};
const harnesses = [
  { id: "codex", available: true, availabilityPending: false },
] as const;
const changes: Record<string, Partial<FirstSendIntent>> = {
  person: { person: "other" },
  payer: { payer: "team" },
  environment: { team: "other" },
  guest: { hostId: "other" },
  edit: { revision: 6 },
  folder: { folder: 3 },
  explicit: { chosen: true },
  harness: {
    values: {
      ...values,
      selection: { ...values.selection, harnessId: "claude" },
    },
  },
  model: {
    values: {
      ...values,
      selection: { ...values.selection, modelSlug: "astra" },
    },
  },
  effort: { values: { ...values, reasoning: "high" } },
  account: {
    values: {
      ...values,
      selection: { ...values.selection, profileId: "other" },
    },
  },
};

describe.each(["PMH", "PHM", "MPH", "MHP", "HPM", "HMP"])(
  "provider, selected model and harness answers in order %s",
  (order) => {
    it.each(["company", null])(
      "keeps the first confirmed login %s and checks every change at every boundary",
      (profile) => {
        let press = initial;
        for (let i = 0; i <= order.length; i++) {
          const seen = order.slice(0, i);
          const ready = seen.includes("P");
          const evidence = {
            intent,
            valid: true,
            ready,
            profile: ready ? profile : undefined,
            models: seen.includes("M"),
            settings: { ...settings, profileId: profile },
            environment: ready ? "A" : undefined,
            confirmed: true,
            harnesses: seen.includes("H") ? harnesses : undefined,
          };
          for (const [field, patch] of Object.entries(changes)) {
            expect(
              decideFirstSend(press, {
                ...evidence,
                intent: { ...intent, ...patch },
              }),
              field + " after " + seen,
            ).toBeNull();
          }
          expect(
            decideFirstSend(press, { ...evidence, valid: false }),
          ).toBeNull();
          if (press.profile !== undefined) {
            for (const changed of [
              profile === null ? "company" : null,
              "other",
              undefined,
            ]) {
              expect(
                decideFirstSend(press, { ...evidence, profile: changed }),
              ).toBeNull();
            }
          }
          if (press.environment !== undefined) {
            for (const environment of ["B", null, undefined])
              expect(
                decideFirstSend(press, { ...evidence, environment }),
              ).toBeNull();
          }
          for (const patch of [
            { model: "astra" },
            { permissionMode: "full_access" },
            { reasoningEffort: "high" },
            { serviceTier: "priority" },
            { ultracode: true },
          ] as const) {
            const clamped = decideFirstSend(press, {
              ...evidence,
              settings: { ...evidence.settings, ...patch },
            });
            if (i === 3) expect(clamped).toBeNull();
            else expect(clamped).toMatchObject({ send: false });
          }
          const result = decideFirstSend(press, evidence);
          expect(result).toEqual({
            send: i === 3,
            profile: evidence.profile,
            environment: evidence.environment,
          });
          press = {
            ...initial,
            profile: evidence.profile,
            environment: evidence.environment,
          };
        }
      },
    );
  },
);

it("rejects expiry, an absent harness, an unconfirmed model", () => {
  const press = initial;
  const yes = {
    intent,
    valid: true,
    ready: true,
    profile: "company",
    models: true,
    confirmed: true,
    settings: { ...settings, profileId: "company" },
    environment: null,
    harnesses,
  };
  const unavailable = { ...harnesses[0], available: false };
  expect(
    decideFirstSend(press, {
      ...yes,
      harnesses: [{ ...unavailable, availabilityPending: true }],
    }),
  ).toEqual({ send: false, profile: "company", environment: null });
  for (const no of [
    { valid: false },
    { harnesses: [unavailable] },
    { profile: undefined },
    { harnesses: [] },
    { confirmed: false },
  ])
    expect(decideFirstSend(press, { ...yes, ...no })).toBeNull();
});

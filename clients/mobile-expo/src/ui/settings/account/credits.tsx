import { useEffect, useState } from "react";
import { Alert, Text, View } from "react-native";
import type { AuthenticatedUserCampaignCredit } from "@traycer/protocol/auth";
import type { CreditOffer } from "@traycer/protocol/auth/credit-offers";
import { CREDITS_PAGE } from "@/components/settings/panels/credits-settings.definitions";
import { formatCreditsPlain } from "@/lib/auth/traycer-subscription-content";
import { sandboxBalanceMc } from "@/lib/sandboxes/sandbox-balance";
import {
  resolveAccountContext,
  useAccountContextStore,
} from "@/stores/auth/account-context-store";
import { useAppearance } from "../../appearance";
import type { AccountReads } from "../accountReads";
import { Group, Page, Pending, Row, useReading } from "../controls";
import { useSettings } from "../frame";

const mcPerCredit = 1000;
const credits = (value: number) => `${formatCreditsPlain(value)} credits`;

export type OfferRow =
  | {
      readonly kind: "claimed";
      readonly offer: AuthenticatedUserCampaignCredit;
    }
  | { readonly kind: "claimable"; readonly offer: CreditOffer };

/**
 * The offers the account holds, then each listed one it does not hold yet. A
 * listed `active` offer is a claim the account record has not caught up with,
 * so it reads as claimed.
 */
export function offerRows(
  claimed: readonly AuthenticatedUserCampaignCredit[],
  listed: readonly CreditOffer[],
): readonly OfferRow[] {
  const held = new Set(claimed.map((offer) => offer.campaignId));
  return [
    ...claimed.map((offer) => ({ kind: "claimed" as const, offer })),
    ...listed
      .filter(
        (offer) =>
          !held.has(offer.id) &&
          (offer.claim === "active" ||
            offer.claim === "none" ||
            offer.claim === "sold_out"),
      )
      .map((offer): OfferRow =>
        offer.claim === "active"
          ? {
              kind: "claimed",
              offer: {
                campaignId: offer.id,
                name: offer.name,
                description: offer.description,
                grantCredits: offer.grantCredits,
                remainingCredits: offer.remainingCredits ?? offer.grantCredits,
                endsAt: offer.endsAt,
              },
            }
          : { kind: "claimable", offer },
      ),
  ];
}

const ends = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

const units = [
  { name: "year", minutes: 525_600 },
  { name: "month", minutes: 43_200 },
  { name: "day", minutes: 1_440 },
  { name: "hour", minutes: 60 },
  { name: "minute", minutes: 1 },
] as const;

/** The nearest whole number of the largest unit that fits. */
export function timeLeft(endsAt: string, now: number): string {
  const minutes = Math.max(1, Math.round((Date.parse(endsAt) - now) / 60_000));
  const unit = units.find((entry) => minutes >= entry.minutes) ?? units[4];
  const count = Math.round(minutes / unit.minutes);
  return CREDITS_PAGE.offerTimeLeft(
    `${count} ${unit.name}${count === 1 ? "" : "s"}`,
  );
}

const refusals = {
  "sold-out": CREDITS_PAGE.claimSoldOut,
  "not-running": CREDITS_PAGE.claimNotRunning,
  ineligible: CREDITS_PAGE.claimIneligible,
} as const;

export function Credits() {
  const { account } = useSettings();
  if (account === null)
    return (
      <Page>
        <Balance remaining={12.5} />
      </Page>
    );
  return <Live account={account} />;
}

function Balance({ remaining }: { remaining: number }) {
  const { colors } = useAppearance();
  return (
    <Group footer={CREDITS_PAGE.description}>
      <View style={{ paddingHorizontal: 16, paddingVertical: 22 }}>
        <Text
          selectable
          style={{
            color: colors.text,
            fontSize: 28,
            fontWeight: "700",
            fontVariant: ["tabular-nums"],
          }}
        >
          {CREDITS_PAGE.remaining(credits(remaining))}
        </Text>
      </View>
    </Group>
  );
}

function Live({ account }: { account: AccountReads }) {
  const user = useReading("account", account.user);
  const stored = useAccountContextStore((state) => state.accountContext);
  const personal =
    user.data !== null &&
    resolveAccountContext(
      stored,
      new Set(user.data.teamSubscriptions.map(({ team }) => team.id)),
    ).type === "PERSONAL";
  const listed = useReading("offers", personal ? account.offers : null);
  const [claiming, setClaiming] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const refresh = () =>
    Promise.all([user.refresh(), personal ? listed.refresh() : null]);

  async function claim(id: string) {
    if (claiming !== null) return;
    setClaiming(id);
    try {
      const answer = await account.claimOffer(id);
      if (answer.kind === "unavailable")
        Alert.alert(CREDITS_PAGE.claimFailed, refusals[answer.reason]);
      else if (answer.kind === "unauthorized")
        Alert.alert(CREDITS_PAGE.claimFailed, CREDITS_PAGE.claimSignIn);
      else if (answer.kind === "network-error")
        Alert.alert(CREDITS_PAGE.claimFailed, CREDITS_PAGE.claimUnreachable);
      await refresh();
    } catch {
      Alert.alert(CREDITS_PAGE.claimFailed, CREDITS_PAGE.claimUnreachable);
    } finally {
      setClaiming(null);
    }
  }

  if (user.data === null)
    return (
      <Page>
        <Pending label="credits" reading={user} />
      </Page>
    );
  const offers = (
    personal
      ? offerRows(
          user.data.campaignCredits ?? [],
          listed.failed ? [] : (listed.data ?? []),
        )
      : []
  ).filter(({ offer }) => Date.parse(offer.endsAt) > now);
  return (
    <Page refresh={refresh}>
      <Balance remaining={(sandboxBalanceMc(user.data) ?? 0) / mcPerCredit} />
      {offers.length > 0 && (
        <Group
          title={CREDITS_PAGE.offersTitle}
          footer={CREDITS_PAGE.offersTerms}
        >
          {offers.map((row) =>
            row.kind === "claimed" ? (
              <Row
                key={row.offer.campaignId}
                label={row.offer.name}
                detail={
                  <Offer
                    description={row.offer.description}
                    endsAt={row.offer.endsAt}
                    now={now}
                    left={
                      row.offer.grantCredits > 0
                        ? row.offer.remainingCredits / row.offer.grantCredits
                        : 0
                    }
                    amount={`${credits(row.offer.remainingCredits)} ${CREDITS_PAGE.offerGrant(credits(row.offer.grantCredits))}`}
                  />
                }
              />
            ) : (
              <Row
                key={row.offer.id}
                label={row.offer.name}
                value={
                  row.offer.claim === "sold_out"
                    ? CREDITS_PAGE.offerSoldOut
                    : CREDITS_PAGE.offerClaim
                }
                busy={claiming === row.offer.id}
                disabled={row.offer.claim === "sold_out" || claiming !== null}
                chevron={false}
                onPress={() => void claim(row.offer.id)}
                detail={
                  <Offer
                    description={row.offer.description}
                    endsAt={row.offer.endsAt}
                    now={now}
                    left={null}
                    amount={credits(row.offer.grantCredits)}
                  />
                }
              />
            ),
          )}
        </Group>
      )}
    </Page>
  );
}

function Offer({
  description,
  endsAt,
  now,
  left,
  amount,
}: {
  description: string | null;
  endsAt: string;
  now: number;
  /** Zero to one, or null for an offer not claimed yet. */
  left: number | null;
  amount: string;
}) {
  const { colors } = useAppearance();
  const line = { color: colors.muted, fontSize: 13, lineHeight: 18 };
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ ...line, color: colors.text }}>{amount}</Text>
      {description !== null && <Text style={line}>{description}</Text>}
      <Text style={line}>
        {`${timeLeft(endsAt, now)} · ${CREDITS_PAGE.offerEnds(ends.format(Date.parse(endsAt)))}`}
      </Text>
      {left !== null && (
        <View
          style={{
            height: 5,
            borderRadius: 3,
            overflow: "hidden",
            backgroundColor: colors.fill,
          }}
        >
          <View
            style={{
              height: 5,
              width: `${Math.max(0, Math.min(1, left)) * 100}%`,
              backgroundColor: colors.primary,
            }}
          />
        </View>
      )}
    </View>
  );
}

import type {
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { useShallow } from "zustand/react/shallow";
import {
  profileCommitId,
  profileDisplayLabel,
} from "@/components/providers/provider-profile-model";
import { toggleHiddenProvider } from "@/components/layout-editor/layout-gestures";
import { ORDER_GROUPS } from "@/components/layout-editor/regions/surface-groups";
import { resolveStatusBarProfileIds } from "@/hooks/rate-limits/use-rate-limit-profile-selection";
import { writeArrangement } from "@/lib/layout/arrangement-gestures";
import {
  DEFAULT_ARRANGEMENT,
  movedWithin,
  withShownProfileIds,
  type LayoutArrangement,
} from "@/lib/layout/layout-arrangement";
import { reorderedGroups } from "@/lib/layout/layout-diff";
import { providerDisplayName } from "@/lib/provider-ordering";
import {
  isRateLimitCapableProvider,
  type RateLimitProviderId,
} from "@/lib/rate-limit-providers";
import { isWindowedRateLimitProvider } from "@/lib/rate-limits/rate-limit-window-catalog";
import {
  selectLastProfileByHarness,
  useComposerHarnessMemoryStore,
} from "@/stores/composer/composer-harness-memory-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import {
  Group,
  Note,
  Page,
  Pending,
  Row,
  Toggle,
  rpc,
  useReading,
} from "../../controls";
import { useSettings } from "../../frame";
import { ReorderPage } from "../fields";

interface Listed {
  readonly id: RateLimitProviderId;
  readonly profiles: readonly ProviderProfile[];
}

function listed(
  arrangement: LayoutArrangement,
  providers: ProvidersListResponse["providers"],
): readonly Listed[] {
  return arrangement.usageProviders.flatMap((id) => {
    const provider = providers.find((entry) => entry.providerId === id);
    return provider !== undefined &&
      provider.enabled &&
      (provider.usageReporting ?? isRateLimitCapableProvider(id)) &&
      isWindowedRateLimitProvider(id)
      ? [{ id, profiles: provider.profiles }]
      : [];
  });
}

/** Moves one listed provider; providers this computer lacks keep their slots. */
function moveProvider(id: string, toIndex: number, shown: readonly string[]) {
  const { arrangement } = useLayoutStore.getState();
  const visible = arrangement.usageProviders.filter((entry) =>
    shown.includes(entry),
  );
  const from = visible.findIndex((entry) => entry === id);
  if (from < 0) return;
  const moved = movedWithin(visible, from, toIndex);
  let index = 0;
  writeArrangement({
    ...arrangement,
    usageProviders: arrangement.usageProviders.map((entry) =>
      shown.includes(entry) ? (moved[index++] ?? entry) : entry,
    ),
  });
}

/** Which providers and accounts the usage readings draw, and their order. */
export function ProfilesPage() {
  const { remote, hostName, push } = useSettings();
  const arrangement = useLayoutStore((state) => state.arrangement);
  const reading = useReading(
    `usage-profiles/${remote?.hostId ?? "sample"}`,
    async () =>
      remote === null
        ? []
        : (await rpc(remote, "providers.list", { native: null })).providers,
  );
  if (reading.data === null)
    return (
      <Page refresh={reading.refresh}>
        <Pending label="profiles" reading={reading} />
      </Page>
    );
  const providers = listed(arrangement, reading.data);
  const ids = providers.map(({ id }) => id);
  return (
    <Page refresh={reading.refresh}>
      <Note>{ORDER_GROUPS.usageProviders.description}</Note>
      {providers.length === 0 && (
        <Note>{`No providers on ${hostName} report usage limits.`}</Note>
      )}
      {providers.length > 1 && (
        <Group>
          <Row
            label="Reorder"
            symbol="arrow.up.arrow.down"
            onPress={() =>
              push({
                title: "Reorder",
                body: (
                  <ReorderPage
                    items={ids.map((id) => ({
                      id,
                      label: providerDisplayName(id),
                    }))}
                    onMove={(id, toIndex) => moveProvider(id, toIndex, ids)}
                  />
                ),
              })
            }
          />
          {reorderedGroups(arrangement).includes("usageProviders") && (
            <Row
              label="Revert order"
              symbol="arrow.uturn.backward"
              chevron={false}
              onPress={() =>
                writeArrangement({
                  ...arrangement,
                  usageProviders: DEFAULT_ARRANGEMENT.usageProviders,
                })
              }
            />
          )}
        </Group>
      )}
      {providers.map((provider) => (
        <Provider
          key={provider.id}
          provider={provider}
          arrangement={arrangement}
          hostId={remote?.hostId ?? null}
        />
      ))}
    </Page>
  );
}

function Provider({
  provider: { id, profiles },
  arrangement,
  hostId,
}: {
  provider: Listed;
  arrangement: LayoutArrangement;
  hostId: string | null;
}) {
  const lastProfileByHarness = useComposerHarnessMemoryStore(
    useShallow((state) => selectLastProfileByHarness(state, hostId)),
  );
  const drawn = resolveStatusBarProfileIds(
    {
      shownProfiles:
        hostId === null ? {} : (arrangement.shownProfiles[hostId] ?? {}),
      lastProfileByHarness,
    },
    id,
    profiles,
  );
  return (
    <Group
      footer={
        profiles.length > 1
          ? "One profile stays shown. Hide the provider instead."
          : undefined
      }
    >
      <Toggle
        label={providerDisplayName(id)}
        value={!arrangement.hiddenProviders.includes(id)}
        onChange={(shown) => toggleHiddenProvider(id, arrangement, shown)}
      />
      {profiles.length > 1 &&
        profiles.map((profile) => {
          const profileId = profileCommitId(profile);
          const shown = drawn.includes(profileId);
          return (
            <Toggle
              key={profile.profileId}
              label={profileDisplayLabel(profile)}
              value={shown}
              disabled={hostId === null || (shown && drawn.length <= 1)}
              onChange={(next) => {
                if (hostId === null) return;
                writeArrangement({
                  ...arrangement,
                  shownProfiles: withShownProfileIds(
                    arrangement.shownProfiles,
                    hostId,
                    id,
                    next
                      ? [...drawn, profileId]
                      : drawn.filter((entry) => entry !== profileId),
                  ),
                });
              }}
            />
          );
        })}
    </Group>
  );
}

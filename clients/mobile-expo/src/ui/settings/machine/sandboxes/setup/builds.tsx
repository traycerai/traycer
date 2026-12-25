import { useState } from "react";
import type { SandboxSetupSettings } from "@/components/sandbox-setup/sandbox-setup-account";
import { setupErrorText } from "@/components/sandbox-setup/sandbox-setup-error-text";
import {
  approvedSetupBuild,
  platformName,
  setupBuildOutcome,
  type PlatformSetupSettings,
  type SetupBuildOutcome,
} from "@/components/sandbox-setup/sandbox-setup-platforms";
import { formatRelativeTimestamp } from "@/lib/relative-time";
import { sandboxSetupBuildAnchor } from "@/stores/sandboxes/sandboxes-page-store";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { formatCredits } from "@traycer-clients/shared/sandboxes/sandbox-pricing";
import type { MenuItem } from "../../../../shell/bar";
import { useNavigator } from "../../../../shell/navigator";
import { Group, Row } from "../../../controls";
import { useSettings } from "../../../frame";
import { useHeld } from "../../cell";
import { Refusal } from "../parts";
import type { FixWithAgent } from "./agent";
import { openLog } from "./log";
import { More, Standing, type Tone } from "./parts";
import type { SetupStore } from "./store";

const SHOWN_AT_ONCE = 5;

const OUTCOMES: Readonly<
  Record<SetupBuildOutcome, { readonly tone: Tone; readonly name: string }>
> = {
  queued: { tone: "quiet", name: "Queued" },
  building: { tone: "quiet", name: "Building" },
  built: { tone: "success", name: "Built" },
  failed: { tone: "destructive", name: "Failed" },
  replaced: { tone: "quiet", name: "Replaced" },
  stopped: { tone: "quiet", name: "Stopped" },
  cancelled: { tone: "quiet", name: "Cancelled" },
};

/** A build with no time yet is waiting to start, so it is the newest. */
const timeOf = ({ endedAt, startedAt }: SandboxSetupBuild) =>
  endedAt ?? startedAt ?? Number.MAX_SAFE_INTEGER;

/** Who approved the script a build ran; null once that account is erased. */
function approverOf(
  history: SandboxSetupSettings["history"],
  build: SandboxSetupBuild,
  viewerId: string | null,
): string | null {
  const approver =
    history.find(({ versionId }) => versionId === build.versionId)?.approver ??
    null;
  if (approver === null) return null;
  return approver.userId === viewerId ? "you" : approver.displayName;
}

/** Every system's builds in one list, newest first. */
export function Builds({
  store,
  platforms,
  now,
  anchor,
  fix,
}: {
  store: SetupStore;
  platforms: readonly PlatformSetupSettings[];
  now: number;
  /** The row the page was opened at. */
  anchor: string | null;
  fix: FixWithAgent;
}) {
  const { remote } = useSettings();
  const navigator = useNavigator();
  const { using, useFailed } = useHeld(store.images);
  const [count, setCount] = useState(SHOWN_AT_ONCE);
  const builds = platforms
    .flatMap((platform) =>
      platform.builds.map((build) => ({ build, platform })),
    )
    .sort((a, b) => timeOf(b.build) - timeOf(a.build));
  if (builds.length === 0) return null;
  const newest = (os: SandboxSetupBuild["os"]) =>
    builds.findIndex(({ build }) => build.os === os);
  // The other system's builds can fill the first page.
  const wanted = builds.findIndex(
    ({ build }) => sandboxSetupBuildAnchor(build.os) === anchor,
  );
  const shown = builds.slice(0, Math.max(count, wanted + 1));
  return (
    <Group
      title="Builds"
      footer={
        (useFailed || fix.failedBuildId !== null) && (
          <Refusal>{setupErrorText[useFailed ? "save" : "load"]}</Refusal>
        )
      }
    >
      {shown.map(({ build, platform }, index) => {
        const { settings, runningBuild } = platform;
        const { buildId } = build;
        const outcome = setupBuildOutcome(build);
        const { tone, name } = OUTCOMES[outcome];
        const inUse = buildId === runningBuild?.buildId;
        const approver = approverOf(
          settings.history,
          build,
          remote?.userId ?? null,
        );
        const at = build.endedAt ?? build.startedAt;
        const running = outcome === "queued" || outcome === "building";
        const log = () => openLog(navigator, store, buildId);
        const onFix =
          settings.canEdit &&
          build.failureKind === "script" &&
          buildId === approvedSetupBuild(platform)?.buildId
            ? fix.fixFor(build)
            : null;
        const items: readonly MenuItem[] = [
          ...(onFix === null
            ? []
            : [
                {
                  title: "Fix with an agent",
                  symbol: "wand.and.stars" as const,
                  disabled: fix.pendingBuildId !== null,
                  onPress: onFix,
                },
              ]),
          ...(settings.canEdit && build.state === "built" && !inUse
            ? [
                {
                  title: "Use this",
                  symbol: "arrow.uturn.backward" as const,
                  disabled: using !== null,
                  onPress: () =>
                    void store.startFrom(buildId, settings.setup.turnOnCount),
                },
              ]
            : []),
          { title: "Open log", symbol: "doc.text", onPress: log },
        ];
        const os = platformName(build.os);
        return (
          <Row
            key={buildId}
            anchor={
              index === newest(build.os)
                ? sandboxSetupBuildAnchor(build.os)
                : null
            }
            label={approver === null ? os : `${os} · by ${approver}`}
            detail={
              <Standing
                tone={tone}
                state={inUse ? `${name} · In use` : name}
                about={[
                  at === null ? null : formatRelativeTimestamp(at, now),
                  running
                    ? null
                    : `${formatCredits(build.costMillicredits)} credits`,
                ]
                  .filter((part) => part !== null)
                  .join(" · ")}
              />
            }
            busy={using === buildId || fix.pendingBuildId === buildId}
            chevron={false}
            onPress={log}
          >
            <More label={`Actions for the ${os} build`} items={items} />
          </Row>
        );
      })}
      {shown.length < builds.length && (
        <Row
          label="Show older"
          chevron={false}
          onPress={() => setCount(shown.length + SHOWN_AT_ONCE)}
        />
      )}
    </Group>
  );
}

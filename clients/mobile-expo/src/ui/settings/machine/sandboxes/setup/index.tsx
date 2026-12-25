import { useEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type {
  SandboxSetupOs,
  SandboxSetupSettings,
} from "@/components/sandbox-setup/sandbox-setup-account";
import { setupErrorText } from "@/components/sandbox-setup/sandbox-setup-error-text";
import {
  platformName,
  setupImageStatus,
  type PlatformSetupSettings,
} from "@/components/sandbox-setup/sandbox-setup-platforms";
import { relativeTimeInSentence } from "@/lib/relative-time";
import {
  isSandboxSetupReviewAnchor,
  sandboxSetupReviewAnchor,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useAppearance } from "../../../../appearance";
import { MONO } from "../../../../resources/files/CodeView";
import { Group, Note, Page, Pending, Row, Segments } from "../../../controls";
import { AnchorContext, useBarButtons, useSettings } from "../../../frame";
import { useCell, useHeld } from "../../cell";
import { useMinute, useSandboxService } from "../model";
import { Refusal } from "../parts";
import { useFixWithAgent, useSetupDraft } from "./agent";
import { Builds } from "./builds";
import { Blank, More, SetupFailed, Standing } from "./parts";
import { Repositories } from "./repositories";
import { ReviewPage, Waiting, type Reviewed } from "./review";
import { ScriptPage, scriptTitle } from "./script";
import { SYSTEMS, setupStoreOf, useSetup, type SetupStore } from "./store";

const PREVIEW_LINES = 8;

/** The script new sandboxes are set up with, its image, and who may change it. */
export function SandboxSetup({
  tabs,
  environmentId,
  anchor,
}: {
  tabs: ReactNode;
  /** Null until the environments are read. */
  environmentId: string | null;
  /** The build or the review the page was opened at. */
  anchor: string | null;
}) {
  const service = useSandboxService();
  const environments = useCell(service.fleet.environments);
  useBarButtons("right", []);
  if (environmentId === null)
    return (
      <Page>
        {tabs}
        {environments.data === null ? (
          <Pending label="your environments" reading={environments} />
        ) : (
          <Note>Setup is off for this environment.</Note>
        )}
      </Page>
    );
  const store = setupStoreOf(service, environmentId);
  if (store === null)
    return (
      <Page>
        {tabs}
        <Note>Sign in to see this environment’s setup.</Note>
      </Page>
    );
  return (
    <AnchorContext.Provider value={anchor}>
      <EnvironmentSetup store={store} tabs={tabs} anchor={anchor} />
    </AnchorContext.Provider>
  );
}

function EnvironmentSetup({
  store,
  tabs,
  anchor,
}: {
  store: SetupStore;
  tabs: ReactNode;
  anchor: string | null;
}) {
  const { computer, open, push } = useSettings();
  const { platforms, unread, failed } = useSetup(store);
  const now = useMinute();
  const fix = useFixWithAgent(computer, store);
  const waiting = platforms.flatMap(({ target, settings }) =>
    waitingOn(target.os, settings),
  );
  const review = (reviewed: Reviewed) =>
    push({
      title: "Review",
      body: <ReviewPage store={store} reviewed={reviewed} />,
    });
  useRequestedReview(store, anchor, review);

  const problem = failed !== null && (
    <SetupFailed
      error={failed.error}
      retrying={failed.retrying}
      onRetry={() => void store.reread()}
    />
  );
  if (platforms.length === 0)
    return (
      <Page refresh={store.reread}>
        {tabs}
        {problem ||
          (unread ? (
            <Pending
              label="setup"
              reading={{ failed: false, refresh: store.reread }}
            />
          ) : (
            <Note>Setup is off for this environment.</Note>
          ))}
      </Page>
    );
  const mayEdit = platforms.some(({ settings }) => settings.canEdit);
  return (
    <Page refresh={store.reread}>
      {tabs}
      <Note>
        New sandboxes start from an image, built by running your setup script.
        {!mayEdit && " Only editors can change it."}
      </Note>
      {!mayEdit && (
        <Group>
          <Row
            label="Members"
            symbol="person.2"
            onPress={() => open("members", null)}
          />
        </Group>
      )}
      {problem}
      {waiting.length > 0 && (
        <Group title="Waiting for you">
          {waiting.map((reviewed) => (
            <Waiting
              key={reviewed.entry.versionId}
              store={store}
              reviewed={reviewed}
              onReview={() => review(reviewed)}
            />
          ))}
        </Group>
      )}
      <Script store={store} platforms={platforms} now={now} />
      <Repositories
        store={store}
        platforms={platforms}
        unread={unread}
        fix={fix}
      />
      <Builds
        store={store}
        platforms={platforms}
        now={now}
        anchor={anchor}
        fix={fix}
      />
    </Page>
  );
}

/** The versions waiting for this person to save them. */
function waitingOn(
  os: SandboxSetupOs,
  settings: SandboxSetupSettings | null,
): readonly Reviewed[] {
  return settings?.canEdit === true
    ? settings.waiting.map((entry) => ({ entry, os }))
    : [];
}

/**
 * Opens the review a notice named, once a read newer than the notice lists it.
 * A version that no longer waits for this person leaves them on its setup.
 */
function useRequestedReview(
  store: SetupStore,
  anchor: string | null,
  open: (reviewed: Reviewed) => void,
) {
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  useEffect(() => {
    if (anchor === null || !isSandboxSetupReviewAnchor(anchor)) return;
    let left = false;
    void store.reread().then(() => {
      if (left) return;
      const wanted = SYSTEMS.flatMap((os) => waitingOn(os, store.on(os))).find(
        ({ entry }) => sandboxSetupReviewAnchor(entry.versionId) === anchor,
      );
      if (wanted !== undefined) latest.current(wanted);
    });
    return () => {
      left = true;
    };
  }, [store, anchor]);
}

function Script({
  store,
  platforms,
  now,
}: {
  store: SetupStore;
  platforms: readonly PlatformSetupSettings[];
  now: number;
}) {
  const { computer, push } = useSettings();
  const draftFor = useSetupDraft(computer, store.environmentId);
  const { rebuilding, rebuildFailed } = useHeld(store.images);
  const scripts = useHeld(store.scripts);
  const [picked, setPicked] = useState(platforms[0].target.os);
  const shown =
    platforms.find(({ target }) => target.os === picked) ?? platforms[0];
  const { os } = shown.target;
  const { approved, canEdit } = shown.settings;
  const { draft } = scripts[os];
  const name = platformName(os);
  const openDraft = canEdit ? draftFor(os) : null;
  const setUp =
    openDraft === null
      ? null
      : () => openDraft("Set up this environment.", null, null);
  return (
    <>
      {platforms.length > 1 && (
        <Segments
          label="Setup script platform"
          options={platforms.map(({ target }) => target.os)}
          value={os}
          display={platformName}
          onChange={setPicked}
        />
      )}
      <Group
        title={`Setup script (${name})`}
        footer={rebuildFailed && <Refusal>{setupErrorText.save}</Refusal>}
      >
        <Row
          label="Image"
          detail={<ImageLine platform={shown} now={now} />}
          busy={rebuilding === os}
        >
          {canEdit && approved !== null && (
            <More
              label={`More for the ${name} script`}
              items={[
                {
                  title: "Rebuild image",
                  subtitle: "Runs the script again and makes a new image",
                  symbol: "arrow.clockwise",
                  disabled: rebuilding !== null,
                  onPress: () => void store.rebuild(os),
                },
                ...(setUp === null
                  ? []
                  : [
                      {
                        title: "Set up with an agent",
                        subtitle: "An agent updates the script in a new task",
                        symbol: "wand.and.stars" as const,
                        onPress: setUp,
                      },
                    ]),
              ]}
            />
          )}
        </Row>
        {approved === null ? (
          <>
            <Blank>
              {`${name} sandboxes start blank until an agent sets them up.`}
            </Blank>
            {setUp !== null && (
              <Row
                label="Set up with an agent"
                symbol="wand.and.stars"
                onPress={setUp}
              />
            )}
          </>
        ) : approved.script === null ? (
          <Blank>Only editors can see the script.</Blank>
        ) : (
          <Row
            label={canEdit ? "Edit script" : "Script"}
            detail={
              <Preview
                script={draft?.script ?? approved.script}
                unsaved={draft !== null}
              />
            }
            onPress={() =>
              push({
                title: scriptTitle(os),
                body: <ScriptPage store={store} os={os} />,
              })
            }
          />
        )}
      </Group>
    </>
  );
}

function ImageLine({
  platform,
  now,
}: {
  platform: PlatformSetupSettings;
  now: number;
}) {
  const status = setupImageStatus(platform);
  const since = (word: string, at: number | null) =>
    at === null ? null : `${word} ${relativeTimeInSentence(at, now)}`;
  switch (status.kind) {
    case "not-set-up":
      return <Standing tone={null} state="Not set up" about={null} />;
    case "building":
      return (
        <Standing
          tone="quiet"
          state="Building"
          about={since("started", status.startedAt)}
        />
      );
    case "failed":
      return <Standing tone="destructive" state="Build failed" about={null} />;
    case "cancelled":
      return <Standing tone="quiet" state="Image not built" about={null} />;
    case "ready":
      return (
        <Standing
          tone="success"
          state="Image ready"
          about={since("built", status.builtAt)}
        />
      );
  }
}

function Preview({ script, unsaved }: { script: string; unsaved: boolean }) {
  const { colors } = useAppearance();
  return (
    <View style={{ gap: 6 }}>
      {unsaved && <Standing tone="warning" state="Unsaved" about={null} />}
      <Text
        numberOfLines={PREVIEW_LINES}
        style={[styles.preview, { color: colors.muted }]}
      >
        {script.trim() === "" ? "Empty" : script}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  preview: { fontFamily: MONO, fontSize: 12, lineHeight: 17 },
});

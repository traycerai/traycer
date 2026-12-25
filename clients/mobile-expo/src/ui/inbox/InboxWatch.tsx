import { useEffect, useMemo, useRef } from "react";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useImportedUnseenStore } from "@/stores/session-import/imported-unseen-store";
import type { NotificationFeed } from "../../live/directory/notifications";
import { onOrganizationFailure } from "../../live/directory/organization/view";
import { runnerHost } from "../auth/session";
import { toast } from "../parts";
import { useFrame } from "../shell/frame-context";
import { useNavigator } from "../shell/navigator";
import { Arrivals } from "./arrivals/Arrivals";
import { feedOf } from "./feed";
import { parsePushTap } from "./push";
import { useOpenNotice } from "./useOpenNotice";

const LISTED_WITHIN_MS = 20_000;
const noWork = () => undefined;

/** Marks the tapped notice read, once the feed has it. */
function readWhenListed(feed: NotificationFeed, entryId: string) {
  const find = () => {
    const { attention, recent } = feed.get();
    return [...attention, ...recent].find(
      (row) => row.source === "cloud" && row.sourceId === entryId,
    );
  };
  const read = () => {
    const row = find();
    if (!row) return false;
    if (row.readAt === null) void feed.markRead(row).catch(noWork);
    return true;
  };
  if (read()) return;
  const stop = () => {
    clearTimeout(timer);
    unsubscribe();
  };
  const timer = setTimeout(() => stop(), LISTED_WITHIN_MS);
  const unsubscribe = feed.subscribe(() => {
    if (read()) stop();
  });
}

/**
 * Ties the notifications to the phone around the app: one that arrives shows
 * and sounds, a tapped one opens its place, the icon counts the ones waiting,
 * the ones read elsewhere leave the phone's list, an imported task stops being
 * new once it is open, and a label edit that was lost says so. Mount once, in the signed-in app.
 */
export function InboxWatch() {
  const { computer, frame } = useFrame();
  const go = useNavigator();
  const live = computer?.remote ? computer : null;
  const feed = useMemo(() => live && feedOf(live), [live]);
  const openNotice = useOpenNotice();
  const { place } = frame;
  const openTaskId = place.kind === "home" ? null : place.task.id;
  const latest = useRef(feed);
  useEffect(() => {
    latest.current = feed;
  });

  useEffect(
    () => onOrganizationFailure((message) => toast({ message, tone: "error" })),
    [],
  );

  useEffect(() => {
    if (openTaskId !== null)
      useImportedUnseenStore.getState().markSeen(openTaskId);
  }, [openTaskId]);

  useEffect(() => {
    const { appIconBadge } = runnerHost;
    if (!appIconBadge || !feed) return;
    let shown: number | null = null;
    const show = () => {
      const { attentionCount } = feed.get();
      if (attentionCount === shown) return;
      shown = attentionCount;
      void appIconBadge.setCount(attentionCount).catch(noWork);
    };
    show();
    return feed.subscribe(show);
  }, [feed]);

  useEffect(() => {
    const { deliveredNotifications } = runnerHost;
    if (!deliveredNotifications) return;
    return useCloudNotificationsStore.subscribe((state, last) => {
      if (state.rows === last.rows || !state.hasSnapshot) return;
      if (state.accountId !== null)
        deliveredNotifications.noteCloudFeedFrame(state.accountId);
    });
  }, []);

  useEffect(() => {
    const taps = runnerHost.notifications.onClick((tap) => {
      const parsed = parsePushTap(tap);
      if (!parsed) {
        go.openNotifications();
        return;
      }
      const { payload, entryId, originHostId } = parsed;
      void openNotice(payload, originHostId).then((opened) => {
        if (!opened) go.openNotifications();
        const { current } = latest;
        if (current && entryId) readWhenListed(current, entryId);
      });
    });
    return () => taps.dispose();
  }, [go, openNotice]);
  return live?.remote ? (
    <Arrivals computer={live} userId={live.remote.userId} />
  ) : null;
}

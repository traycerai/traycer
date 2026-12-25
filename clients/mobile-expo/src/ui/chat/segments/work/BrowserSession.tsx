import { resolveTabTitle } from "@/lib/browser-view/browser-tab-display";
import type { BrowserSessionReference } from "@traycer/protocol/persistence/epic/content-blocks";
import { AppText } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { useScreenActive } from "../../../shell/stack";
import { openBrowser } from "../../../tools/browser/open";
import { useBrowserSessions } from "../../../tools/browser/sessions";
import { useTranscript } from "../context";
import { Line } from "./parts";

/** A browser the agent opened in the task. Its tab is followed while it shows. */
export function BrowserSession({
  session,
}: {
  session: BrowserSessionReference;
}) {
  const navigator = useNavigator();
  const { computer, taskId } = useTranscript();
  const { hostId, profile, sessionId, tabId } = session;
  const here = computer.remote?.hostId === hostId;
  const { live, kept } = useBrowserSessions(
    here ? computer.remote : null,
    taskId,
    useScreenActive(),
  );
  const tabs = kept?.items.find((item) => item.sessionId === sessionId)?.tabs;
  const open = tabs?.filter((tab) => tab.status !== "closing") ?? [];
  const tab = open.find((item) => item.tabId === tabId) ?? open.at(0);
  const title = tab === undefined ? session.title : resolveTabTitle(tab);
  const status = !here
    ? null
    : kept === null
      ? live?.lifecycle === "failed" || live?.lifecycle === "closed"
        ? "Unavailable"
        : null
      : tab !== undefined
        ? null
        : tabs?.some((item) => item.status === "closing")
          ? "Closing…"
          : "Closed";
  const reachable = !here || tab !== undefined;
  return (
    <Line
      symbol="globe"
      title={`Browser · ${profile === "primary" ? "Primary" : "Isolated"}`}
      detail={title}
      figures={
        status === null ? null : (
          <AppText kind="footnote" tone="muted">
            {status}
          </AppText>
        )
      }
      open={reachable ? false : null}
      onPress={
        reachable
          ? () =>
              openBrowser(navigator, title ?? "Browser", {
                computer,
                taskId,
                hostId,
                sessionId,
                tabId: tab?.tabId ?? tabId,
              })
          : undefined
      }
    />
  );
}

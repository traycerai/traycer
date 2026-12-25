import type { ProviderMcpRemedy } from "@traycer/protocol/host/provider-native-schemas";
import { StyleSheet, View } from "react-native";
import type { MenuItem } from "../../../shell/bar";
import { IconButton } from "../../../shell/controls";
import { MenuButton } from "../../../shell/menu";
import { Button } from "../render/ui/button";
import { MutedAgentSpinner, TooltipWrapper } from "../render/ui/quiet";
import { Switch } from "../render/ui/toggles";

/** The props `provider-mcp-tab.tsx` gives its own row of buttons. */
interface McpServerActionsProps {
  readonly serverName: string;
  readonly serverEnabled: boolean;
  readonly pending: boolean;
  readonly confirmationPending: boolean;
  readonly showLogin: boolean;
  readonly showLogout: boolean;
  readonly showForceReauth: boolean;
  readonly canRemove: boolean;
  readonly canToggleServer: boolean;
  readonly toggleLockedNote: string | null;
  readonly remedy: ProviderMcpRemedy | null;
  readonly canDiscover: boolean;
  readonly onLogin: () => void;
  readonly onLogout: () => void;
  readonly onForceReauth: () => void;
  readonly onRefresh: () => void;
  readonly onDelete: () => void;
  readonly onToggleServer: (enabled: boolean) => void;
  readonly onRemedy: () => void;
}

/**
 * An MCP server's switch, with the rest behind one menu. What the server waits
 * for gets a button of its own under the row.
 */
export function McpServerActions({
  serverName,
  serverEnabled,
  pending,
  confirmationPending,
  showLogin,
  showLogout,
  showForceReauth,
  canRemove,
  canToggleServer,
  toggleLockedNote,
  remedy,
  canDiscover,
  onLogin,
  onLogout,
  onForceReauth,
  onRefresh,
  onDelete,
  onToggleServer,
  onRemedy,
}: McpServerActionsProps) {
  const menu: MenuItem[] = [];
  if (canDiscover)
    menu.push({
      title: "Refresh",
      symbol: "arrow.clockwise",
      onPress: onRefresh,
    });
  if (showForceReauth)
    menu.push({
      title: "Re-authenticate",
      symbol: "person.badge.key",
      onPress: onForceReauth,
    });
  if (showLogout)
    menu.push({
      title: "Log out",
      symbol: "rectangle.portrait.and.arrow.right",
      onPress: onLogout,
    });
  if (canRemove)
    menu.push({
      title: "Delete",
      symbol: "trash",
      destructive: true,
      onPress: onDelete,
    });
  const held = pending || confirmationPending;
  return (
    <>
      <View style={styles.end}>
        {pending && <MutedAgentSpinner />}
        {canToggleServer && (
          <TooltipWrapper label={toggleLockedNote}>
            <Switch
              checked={serverEnabled}
              disabled={toggleLockedNote !== null || held}
              onCheckedChange={onToggleServer}
              aria-label={
                toggleLockedNote === null
                  ? `${serverEnabled ? "Disable" : "Enable"} ${serverName}`
                  : `${serverName}: ${toggleLockedNote}`
              }
            />
          </TooltipWrapper>
        )}
        {menu.length > 0 && (
          <MenuButton items={pending ? [] : menu}>
            <IconButton
              symbol="ellipsis"
              label={`Actions for ${serverName}`}
              disabled={pending}
              onPress={null}
            />
          </MenuButton>
        )}
      </View>
      {(showLogin || remedy !== null) && (
        <View style={styles.under}>
          {showLogin && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={onLogin}
            >
              Sign in
            </Button>
          )}
          {remedy !== null && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={held}
              onClick={onRemedy}
              aria-label={`${remedy.label} ${serverName}`}
            >
              {remedy.label}
            </Button>
          )}
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  end: { flexDirection: "row", alignItems: "center", gap: 4 },
  under: { flexBasis: "100%", flexDirection: "row", flexWrap: "wrap", gap: 8 },
});

/**
 * Where the system covers the page right now, from
 * `ios/App/App/CoveredAreasPlugin.swift` to gui-app. iOS only: Android and the
 * browser entry install nothing.
 */
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import {
  setCoveredAreas,
  type CoveredArea,
} from "@traycer-clients/gui-app/src/lib/covered-areas";

interface CoveredAreas {
  readonly areas: ReadonlyArray<CoveredArea>;
}

/** The native plugin's surface. Tests fake this boundary. */
export interface CoveredAreasPluginSlice {
  get(): Promise<CoveredAreas>;
  addListener(
    event: "change",
    listener: (covered: CoveredAreas) => void,
  ): Promise<PluginListenerHandle>;
}

export const CoveredAreasNative =
  registerPlugin<CoveredAreasPluginSlice>("CoveredAreas");

export function startCoveredAreas(plugin: CoveredAreasPluginSlice): void {
  const receive = ({ areas }: CoveredAreas): void => setCoveredAreas(areas);
  void plugin
    .addListener("change", receive)
    .then(() => plugin.get())
    .then(receive)
    .catch(() => {
      // The buttons keep the places they have without this.
    });
}

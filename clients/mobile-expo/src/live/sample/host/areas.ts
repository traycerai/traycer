import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { sampleDashboard } from "../../../ui/create/sample/dashboard";
import { sampleFolders } from "../../../ui/create/sample/folders";
import { sampleArtifacts } from "../../../ui/resources/artifacts/sample/area";
import { settingsArea } from "../../../ui/settings/agents/sample/host";
import type { SampleAnswers } from "./answers";
import type { SampleShells } from "./shells";
import type { SampleStreams } from "./streams";

/** What every area of one sample sign-in shares. */
export interface SampleWorld {
  readonly userId: string;
  readonly hosts: readonly HostListItem[];
  readonly environments: readonly SettingsEnvironment[];
  /** The `-LabStress 1` workspace, which also has the odd and failing cases. */
  readonly full: boolean;
}

/** Called once per sign-in. What a person changes lives in its closure. */
export type SampleArea = (world: SampleWorld) => {
  readonly answers: SampleAnswers;
  readonly streams: SampleStreams;
  /** Set by the one area that runs shells. Every chat reads its own there. */
  readonly shells?: SampleShells;
};

/** Each area's owner adds one line. Two areas must not serve one method. */
export const sampleAreas: readonly SampleArea[] = [
  () => ({ answers: sampleFolders(), streams: {} }),
  () => ({ answers: sampleDashboard(), streams: {} }),
  settingsArea,
  sampleArtifacts,
];

import type {
  DirectoryPage,
  EnvironmentVersion,
} from "@traycer/protocol/environment/directory";
type Home = DirectoryPage["authorized"][number];
export function version(home: Home): EnvironmentVersion {
  const {
    environmentId,
    owner,
    generation,
    directoryRevision,
    rosterRevision,
    audienceRevision,
    accessRevision,
  } = home;
  return {
    environmentId,
    owner,
    generation,
    directoryRevision,
    rosterRevision,
    audienceRevision,
    accessRevision,
  };
}

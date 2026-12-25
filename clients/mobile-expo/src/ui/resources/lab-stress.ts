import { Settings } from "react-native";

const value: unknown = Settings.get("LabStress");

/** Launched with `-LabStress 1`: the samples hold every case QA has to see. */
export const labStress = value !== undefined && value !== null;

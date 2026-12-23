// GetInstances reserves its flags and omits hidden tasks. The service
// collection accepts TASK_ENUM_HIDDEN but also contains unrelated tasks.
export const WINDOWS_EXACT_RUNNING_TASK_INSTANCES = [
  "function Get-ExactTaskRunningInstances($Service, [string]$TaskPath) {",
  "  foreach ($candidate in $Service.GetRunningTasks(1)) {",
  "    if ([string]::Equals([string]$candidate.Path, $TaskPath, [StringComparison]::OrdinalIgnoreCase)) { $candidate }",
  "  }",
  "}",
].join("\n");

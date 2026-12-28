/**
 * Browser-safe interaction contract for the global Worktree storage directory.
 * An empty value keeps the repository-local default; a relative value is
 * resolved inside each repository; an absolute value is shared by all Workspaces.
 */
export interface WorktreePathSettingsView {
  readonly worktreeRoot: string;
  /** Create new Worktrees under a repository-named subfolder. */
  readonly organizeByProject: boolean;
}

export interface WorktreePathSettingsManager {
  getWorktreePathSettings(): Promise<WorktreePathSettingsView>;
  updateWorktreePathSettings(input: {
    readonly worktreeRoot: string;
    readonly organizeByProject: boolean;
    readonly expectedWorktreeRoot: string;
    readonly expectedOrganizeByProject: boolean;
  }): Promise<WorktreePathSettingsView>;
}

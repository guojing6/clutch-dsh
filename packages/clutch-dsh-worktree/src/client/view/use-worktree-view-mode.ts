import { useEffect, useState } from 'react';
import type { WorktreeViewReader } from './worktree-view-read.js';
import {
  effectiveViewMode,
  initialWorkspaceId,
  isGitWorkspaceStatus,
  type SessionListLike,
  type WorkspaceListLike,
  type WorktreeViewMode,
} from './view-mode.js';

export interface ResolvedWorktreeViewModeInput {
  readonly automatic: boolean;
  readonly preferred: unknown;
  readonly available: boolean;
  readonly viewReader: Pick<WorktreeViewReader, 'read'> &
    Partial<Pick<WorktreeViewReader, 'peek' | 'isFresh'>>;
  readonly workspaces: WorkspaceListLike;
  readonly sessions: SessionListLike;
}

interface ResolvedAutoMode {
  readonly workspaceId: string;
  readonly workspacePath: string;
  readonly mode: WorktreeViewMode;
}

/**
 * Resolve the sidebar model from the current Workspace's Git readiness when
 * automatic mode is active. Until the authoritative read settles, or when the
 * read fails, keep the original DSH navigation to avoid presenting Worktree
 * mode for an unconfirmed non-Git Workspace.
 */
export function useWorktreeViewMode(input: ResolvedWorktreeViewModeInput): WorktreeViewMode {
  const { automatic, preferred, available, viewReader, workspaces, sessions } = input;
  const active = automatic && available;
  const workspaceId = active ? initialWorkspaceId(workspaces, sessions) : undefined;
  const workspacePath = workspaceId === undefined
    ? ''
    : workspaces.items.find((workspace) => workspace.workspaceId === workspaceId)?.path ?? '';
  const [resolved, setResolved] = useState<ResolvedAutoMode>();

  useEffect(() => {
    if (!active || workspaceId === undefined) return;
    let current = true;
    const settle = (mode: WorktreeViewMode): void => {
      if (current) setResolved({ workspaceId, workspacePath, mode });
    };
    let pending: Promise<{ readonly readiness?: { readonly status?: unknown } }>;
    try {
      pending = viewReader.read(workspaceId);
    } catch {
      settle('workspace-session');
      return;
    }
    void Promise.resolve(pending).then(
      (view) => settle(
        isGitWorkspaceStatus(view?.readiness?.status) ? 'worktree' : 'workspace-session',
      ),
      () => settle('workspace-session'),
    );
    return () => {
      current = false;
    };
  }, [active, workspaceId, workspacePath, viewReader]);

  if (!available) return 'workspace-session';
  if (!automatic) return effectiveViewMode(preferred, available);
  if (workspaceId === undefined) return 'workspace-session';
  if (resolved?.workspaceId === workspaceId && resolved.workspacePath === workspacePath) {
    return resolved.mode;
  }
  // Reuse only a non-stale cached projection for the first paint. Stale or
  // missing projections settle through the authoritative read above.
  if (viewReader.isFresh?.(workspaceId, Number.POSITIVE_INFINITY) === true) {
    const cached = viewReader.peek?.(workspaceId);
    if (cached !== undefined) {
      return isGitWorkspaceStatus(cached.readiness?.status) ? 'worktree' : 'workspace-session';
    }
  }
  return 'workspace-session';
}

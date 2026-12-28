import { NotificationPresenter } from '../surface/components/NotificationRecovery.js';
import type { WorktreeHeroContextProps } from '../context/WorktreeHeroContext.js';
import { WorktreeHeroContext } from '../context/WorktreeHeroContext.js';
import { WorktreeSurface, type WorktreeSurfaceProps } from '../WorktreeSurface.js';
import type { PropsRenderSlots, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots';
import type { WorkspaceDirectoryFlowState } from '../view/workspace-directory-flow.js';
import { useEffect, useLayoutEffect, useState } from 'react';
import { registerViewModeSetter } from '../view/view-mode-dispatch.js';
import { SidebarViewSwitch } from '../view/SidebarViewSwitch.js';
import type { MountWorkspaceSidebar, WorkspaceSeat } from '../view/sidebar-workspace-slot.js';
import { useWorktreeViewMode } from '../view/use-worktree-view-mode.js';
import {
  isAutoViewMode,
  type SessionListLike,
  type WorkspaceListLike,
} from '../view/view-mode.js';
import {
  WorktreeSectionDialogs,
  type WorktreeSectionDialogsProps,
} from '../dashboard/WorktreeSessionSection.js';

export type WorktreeOverlayProps = WorktreeSurfaceProps &
  PropsRenderSlots<'clutch.worktree.directoryFlow'> &
  Pick<WorktreeHeroContextProps, 'useWorktreeContext'> & {
    readonly mountWorkspaceSidebar: MountWorkspaceSidebar;
    readonly useWorkspaceDirectoryFlow: SnapshotSelectorHook<WorkspaceDirectoryFlowState>;
    readonly cancelDirectoryFlow: () => void;
    readonly sectionDialogs?: Omit<WorktreeSectionDialogsProps, 't'>;
  };

/** Keep view state and center overlays alive while the workspace slot changes occupants. */
export function WorktreeOverlay(props: WorktreeOverlayProps) {
  const [sidebarSeat, setSidebarSeat] = useState<WorkspaceSeat>();
  const preferredMode = props.useStore((state) => state.viewMode);
  const automatic = props.useStore((state) => isAutoViewMode(state));
  const workspaces = props.useWorkspaces((state) => state) as unknown as WorkspaceListLike;
  const sessions = props.useSessions((state) => state) as unknown as SessionListLike;
  const mode = useWorktreeViewMode({
    automatic,
    preferred: preferredMode,
    available: props.available && props.manager !== undefined,
    viewReader: props.viewReader,
    workspaces,
    sessions,
  });
  const directoryFlow = props.useWorkspaceDirectoryFlow((state) => state);
  const active = mode === 'worktree' && props.available && props.manager !== undefined;
  // Entry points outside this overlay (Session panel section, tools) share one setter.
  useEffect(() => {
    registerViewModeSetter(props.actions.setViewMode);
    return () => { registerViewModeSetter(undefined); };
  }, [props.actions.setViewMode]);
  useLayoutEffect(() => {
    if (!active) return;
    const unmount = props.mountWorkspaceSidebar(setSidebarSeat);
    return () => { props.cancelDirectoryFlow(); unmount(); };
  }, [active, props.mountWorkspaceSidebar, props.cancelDirectoryFlow]);
  return (
    <>
      <NotificationPresenter t={props.t} openSettings={props.openErrorSettings} />
      <WorktreeHeroContext {...props} />
      <SidebarViewSwitch
        visible={!active && props.available && props.manager !== undefined}
        label={props.t('mode.open')}
        guide={props.t}
        onOpen={() => { props.actions.setViewMode('worktree'); }}
      />
      <WorktreeSurface {...props} resolvedViewMode={mode} sidebarSeat={sidebarSeat}
        createWorkspace={directoryFlow.available ? props.createWorkspace : undefined} />
      {active && props.renderSlot('clutch.worktree.directoryFlow', directoryFlow.owner)}
      {props.sectionDialogs && <WorktreeSectionDialogs {...props.sectionDialogs} t={props.t} />}
    </>
  );
}

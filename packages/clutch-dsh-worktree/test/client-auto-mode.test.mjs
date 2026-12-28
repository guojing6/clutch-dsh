import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import test from 'node:test';
import * as React from 'react';
import * as JSX from 'react/jsx-runtime';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import ts from 'typescript';
import { useWorktreeViewMode } from '../lib/client/view/use-worktree-view-mode.js';
import * as viewMode from '../lib/client/view/view-mode.js';

async function loadOverlay() {
  const compiled = ts.transpileModule(
    await readFile(new URL('../src/client/overlay/WorktreeOverlay.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const dependencies = {
    react: React,
    'react/jsx-runtime': JSX,
    '../WorktreeSurface.js': {
      WorktreeSurface: (props) => React.createElement('div', {
        'data-surface': true,
        'data-mode': props.resolvedViewMode ?? 'none',
      }),
    },
    '../surface/components/NotificationRecovery.js': { NotificationPresenter: () => null },
    '../context/WorktreeHeroContext.js': { WorktreeHeroContext: () => null },
    '../view/SidebarViewSwitch.js': { SidebarViewSwitch: () => null },
    '../view/view-mode-dispatch.js': { registerViewModeSetter: () => {} },
    '../view/use-worktree-view-mode.js': { useWorktreeViewMode },
    '../view/view-mode.js': viewMode,
    '../dashboard/WorktreeSessionSection.js': { WorktreeSectionDialogs: () => null },
  };
  const exports = {};
  new Function('require', 'exports', compiled)((name) => {
    assert.ok(dependencies[name], name);
    return dependencies[name];
  }, exports);
  return exports.WorktreeOverlay;
}

function harness(WorktreeOverlay, suppliedReader) {
  const dom = new JSDOM('<div id="root"></div>');
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    act: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const readiness = new Map();
  const readCalls = [];
  const viewReader = suppliedReader ?? {
    read: async (workspaceId) => {
      readCalls.push(workspaceId);
      return { workspaceId, readiness: readiness.get(workspaceId) ?? { status: 'noRepository' } };
    },
  };
  const state = {
    store: { viewMode: 'workspace-session', autoMode: true },
    workspaces: { items: [] },
    sessions: { current: undefined, byId: {} },
  };
  let sidebarMounts = 0;
  const mountWorkspaceSidebar = () => {
    sidebarMounts += 1;
    return () => { sidebarMounts -= 1; };
  };
  function App() {
    return React.createElement(WorktreeOverlay, {
      useStore: (select) => select(state.store),
      useWorkspaces: (select) => select(state.workspaces),
      useSessions: (select) => select(state.sessions),
      useWorkspaceDirectoryFlow: (select) => select({ available: false, owner: {} }),
      actions: {
        setViewMode: (mode) => {
          state.store = { ...state.store, viewMode: mode, autoMode: false };
        },
      },
      available: true,
      manager: {},
      viewReader,
      mountWorkspaceSidebar,
      cancelDirectoryFlow() {},
      renderSlot: () => null,
      t: (key) => key,
    });
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  const render = async () => {
    await React.act(async () => {
      root.render(React.createElement(App));
    });
    await React.act(async () => {
      await Promise.resolve();
    });
  };
  const mode = () => dom.window.document.querySelector('[data-surface]')?.getAttribute('data-mode');
  const dispose = async () => {
    await React.act(async () => root.unmount());
    dom.window.close();
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  };
  return { state, readiness, readCalls, render, mode, sidebarMounts: () => sidebarMounts, dispose };
}

const workspaces = {
  items: [
    { workspaceId: 'ws-git', path: '/git', sessionIds: ['s-git'], createdAt: '2026-01-01T00:00:00Z' },
    { workspaceId: 'ws-plain', path: '/plain', sessionIds: ['s-plain'], createdAt: '2026-01-01T00:00:00Z' },
  ],
};

test('automatic mode enters Worktree for the current Git Workspace and follows the selected Workspace', async () => {
  const h = harness(await loadOverlay());
  h.readiness.set('ws-git', { status: 'ready' });
  h.readiness.set('ws-plain', { status: 'noRepository' });
  h.state.workspaces = workspaces;
  h.state.sessions = { current: 's-git', byId: {} };
  try {
    await h.render();
    assert.equal(h.mode(), 'worktree');
    assert.equal(h.sidebarMounts(), 1);
    assert.deepEqual(h.readCalls, ['ws-git']);

    h.state.sessions = { current: 's-plain', byId: {} };
    await h.render();
    assert.equal(h.mode(), 'workspace-session');
    assert.equal(h.sidebarMounts(), 0);
    assert.deepEqual(h.readCalls, ['ws-git', 'ws-plain']);

    h.state.sessions = { current: 's-git', byId: {} };
    await h.render();
    assert.equal(h.mode(), 'worktree');
    assert.equal(h.sidebarMounts(), 1);
  } finally {
    await h.dispose();
  }
});

test('automatic mode keeps a non-Git Workspace in native mode but a manual switch can still open Worktree', async () => {
  const h = harness(await loadOverlay());
  h.readiness.set('ws-plain', { status: 'noRepository' });
  h.state.workspaces = workspaces;
  h.state.sessions = { current: 's-plain', byId: {} };
  try {
    await h.render();
    assert.equal(h.mode(), 'workspace-session');
    assert.equal(h.sidebarMounts(), 0);
    assert.deepEqual(h.readCalls, ['ws-plain']);

    h.state.store = { viewMode: 'worktree', autoMode: false };
    await h.render();
    assert.equal(h.mode(), 'worktree');
    assert.equal(h.sidebarMounts(), 1);
    assert.deepEqual(h.readCalls, ['ws-plain'], 'manual mode must not probe Git again');
  } finally {
    await h.dispose();
  }
});

test('automatic mode treats repositories without an initial commit or local branch as Git Workspaces', async () => {
  for (const status of ['noInitialCommit', 'noLocalBranch']) {
    const h = harness(await loadOverlay());
    h.readiness.set('ws-git', { status });
    h.state.workspaces = workspaces;
    h.state.sessions = { current: 's-git', byId: {} };
    try {
      await h.render();
      assert.equal(h.mode(), 'worktree', status);
    } finally {
      await h.dispose();
    }
  }
});

test('automatic mode falls back to native navigation when the current Workspace read fails', async () => {
  const h = harness(await loadOverlay(), {
    read: () => Promise.reject(new Error('Git config is invalid')),
  });
  h.state.workspaces = workspaces;
  h.state.sessions = { current: 's-git', byId: {} };
  try {
    await h.render();
    assert.equal(h.mode(), 'workspace-session');
    assert.equal(h.sidebarMounts(), 0);
  } finally {
    await h.dispose();
  }
});

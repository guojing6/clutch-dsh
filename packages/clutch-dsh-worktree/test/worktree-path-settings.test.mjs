import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import {
  WorkspaceShardedSidecarRepository,
  WorktreePathSettings,
  createWorktreeManager,
} from '../lib/index.js';

const execFile = promisify(execFileCallback);

async function git(cwd, args) {
  return execFile('git', args, { cwd, encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024 });
}

async function createRepository(root) {
  await mkdir(root, { recursive: true });
  await git(root, ['init']);
  await git(root, ['config', 'user.email', 'test@example.invalid']);
  await git(root, ['config', 'user.name', 'Test User']);
  await git(root, ['branch', '-M', 'main']);
  await writeFile(path.join(root, 'README.md'), '# fixture\n');
  await git(root, ['add', 'README.md']);
  await git(root, ['commit', '-m', 'initial']);
}

function createDshReader(workspaces) {
  return {
    async getWorkspace(workspaceId) {
      const workspace = workspaces.get(workspaceId);
      return workspace ? { ...workspace } : undefined;
    },
    async getSession() {
      return undefined;
    },
    async listSessions() {
      return [];
    },
    async listWorkspaces() {
      return [...workspaces.values()].map((workspace) => ({ ...workspace }));
    },
    async readWorktreeActivity() {
      return { state: 'idle' };
    },
  };
}

async function canonicalPath(value) {
  const resolved = path.resolve(value);
  try {
    return await realpath(resolved);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    return path.join(await realpath(path.dirname(resolved)), path.basename(resolved));
  }
}

test('path settings normalize roots, organize-by-project, and trusted history', async (t) => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'clutch-path-settings-')));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dshHome = path.join(temp, 'dsh-home');
  await mkdir(path.join(dshHome, 'clutch-dsh-worktree'), { recursive: true });
  const store = new WorktreePathSettings(dshHome);

  assert.deepEqual(await store.read(), { worktreeRoot: '', organizeByProject: true });
  assert.deepEqual(await store.trustedRoots(), []);

  // Files written before organize-by-project existed keep the Orca-style default.
  await writeFile(
    path.join(dshHome, 'clutch-dsh-worktree', 'path-settings.json'),
    JSON.stringify({ version: 1, worktreeRoot: 'legacy', trustedRoots: [] }),
  );
  assert.deepEqual(await store.read(), { worktreeRoot: 'legacy', organizeByProject: true });
  const reset = await store.update({
    worktreeRoot: '',
    organizeByProject: true,
    expectedWorktreeRoot: 'legacy',
    expectedOrganizeByProject: true,
  });
  assert.deepEqual(reset, { worktreeRoot: '', organizeByProject: true });

  const relative = await store.update({
    worktreeRoot: '  worktrees/clutch  ',
    organizeByProject: true,
    expectedWorktreeRoot: '',
    expectedOrganizeByProject: true,
  });
  assert.deepEqual(relative, { worktreeRoot: path.normalize('worktrees/clutch'), organizeByProject: true });
  assert.deepEqual(await new WorktreePathSettings(dshHome).read(), relative);

  const firstAbsolute = path.join(temp, 'shared-worktrees-a');
  const firstCanonical = await canonicalPath(firstAbsolute);
  const updated = await store.update({
    worktreeRoot: firstAbsolute,
    organizeByProject: false,
    expectedWorktreeRoot: relative.worktreeRoot,
    expectedOrganizeByProject: true,
  });
  assert.deepEqual(updated, { worktreeRoot: firstCanonical, organizeByProject: false });
  assert.ok((await store.trustedRoots()).some((root) => root === firstCanonical));

  const secondAbsolute = path.join(temp, 'shared-worktrees-b');
  const secondCanonical = await canonicalPath(secondAbsolute);
  const updatedAgain = await store.update({
    worktreeRoot: secondAbsolute,
    organizeByProject: true,
    expectedWorktreeRoot: firstCanonical,
    expectedOrganizeByProject: false,
  });
  assert.deepEqual(updatedAgain, { worktreeRoot: secondCanonical, organizeByProject: true });
  const roots = await store.trustedRoots();
  assert.ok(roots.includes(firstCanonical));
  assert.ok(roots.includes(secondCanonical));

  const remembered = path.join(temp, 'remembered-root');
  await store.rememberRoot(remembered);
  await store.rememberRoot(path.join(temp, 'remembered-root'));
  assert.equal((await store.trustedRoots()).filter((root) => root === path.resolve(remembered)).length, 1);

  await assert.rejects(store.update({
    worktreeRoot: 'other',
    organizeByProject: true,
    expectedWorktreeRoot: 'stale',
    expectedOrganizeByProject: true,
  }), { code: 'WORKTREE_STATE_CONFLICT' });
  await assert.rejects(store.update({
    worktreeRoot: secondCanonical,
    organizeByProject: true,
    expectedWorktreeRoot: secondCanonical,
    expectedOrganizeByProject: false,
  }), { code: 'WORKTREE_STATE_CONFLICT' });
  for (const invalid of ['.', '..', '../outside', path.parse(temp).root]) {
    await assert.rejects(store.update({
      worktreeRoot: invalid,
      organizeByProject: true,
      expectedWorktreeRoot: secondCanonical,
      expectedOrganizeByProject: true,
    }), { code: 'WORKTREE_PATH_INVALID' });
  }
  const file = path.join(temp, 'plain-file');
  await writeFile(file, 'not a directory');
  await assert.rejects(store.update({
    worktreeRoot: file,
    organizeByProject: true,
    expectedWorktreeRoot: secondCanonical,
    expectedOrganizeByProject: true,
  }), { code: 'WORKTREE_PATH_INVALID' });
  await assert.rejects(store.update({
    worktreeRoot: path.join(dshHome, 'clutch-dsh-worktree', 'inside-plugin'),
    organizeByProject: true,
    expectedWorktreeRoot: secondCanonical,
    expectedOrganizeByProject: true,
  }), { code: 'WORKTREE_PATH_INVALID' });
  assert.deepEqual(await store.read(), updatedAgain);
});

test('Orca-style Worktree naming: project folders, custom names, branches, and existing records', { timeout: 90_000 }, async (t) => {
  const tempRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), 'clutch-path-integration-')));
  const dshHome = path.join(tempRoot, 'dsh-home');
  await mkdir(dshHome, { recursive: true });
  const repoOne = path.join(tempRoot, 'repo-one');
  const repoTwo = path.join(tempRoot, 'repo-two');
  await createRepository(repoOne);
  await createRepository(repoTwo);
  const workspaces = new Map([
    ['ws_one', { workspaceId: 'ws_one', projectId: 'project_one', rootPath: repoOne }],
    ['ws_two', { workspaceId: 'ws_two', projectId: 'project_two', rootPath: repoTwo }],
  ]);
  const dsh = createDshReader(workspaces);
  const settings = new WorktreePathSettings(dshHome);
  let manager = createWorktreeManager({ dsh, dshHome, worktreePathSettings: settings });
  t.after(async () => {
    await manager.close();
    await rm(tempRoot, { recursive: true, force: true });
  });
  const update = (worktreeRoot, organizeByProject, expectedWorktreeRoot, expectedOrganizeByProject) =>
    settings.update({ worktreeRoot, organizeByProject, expectedWorktreeRoot, expectedOrganizeByProject });

  const defaultRecord = await manager.createWorktree({
    workspaceId: 'ws_one',
    branch: 'main',
    worktreeName: '用户需求',
  });
  assert.equal(
    defaultRecord.absolutePath,
    path.join(repoOne, '.agents', 'worktrees', 'clutch', 'repo-one', '用户需求'),
  );
  assert.equal(defaultRecord.branch, 'Test-User/用户需求');
  assert.equal(
    (await git(defaultRecord.absolutePath, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim(),
    'Test-User/用户需求',
  );
  assert.equal((await git(repoOne, ['status', '--porcelain'])).stdout, '');

  const relative = await update('worktrees', true, '', true);
  const firstRelative = await manager.createWorktree({
    workspaceId: 'ws_one',
    branch: 'main',
    worktreeName: 'feat-relative-one',
  });
  assert.equal(firstRelative.absolutePath, path.join(repoOne, 'worktrees', 'repo-one', 'feat-relative-one'));
  assert.equal(firstRelative.branch, 'Test-User/feat-relative-one');
  assert.equal(await readFile(path.join(repoOne, 'worktrees', '.gitignore'), 'utf8'), '*\n');
  const secondRelative = await manager.createWorktree({
    workspaceId: 'ws_two',
    branch: 'main',
    worktreeName: 'feat-relative-two',
  });
  assert.equal(secondRelative.absolutePath, path.join(repoTwo, 'worktrees', 'repo-two', 'feat-relative-two'));
  assert.equal(await readFile(path.join(repoTwo, 'worktrees', '.gitignore'), 'utf8'), '*\n');
  assert.equal((await git(repoOne, ['status', '--porcelain'])).stdout, '');
  assert.equal((await git(repoTwo, ['status', '--porcelain'])).stdout, '');

  const existingDirectory = path.join(repoOne, 'existing-worktrees');
  await mkdir(existingDirectory);
  await writeFile(path.join(existingDirectory, 'notes.txt'), 'keep my files\n');
  const existingRelative = await update(
    'existing-worktrees',
    true,
    relative.worktreeRoot,
    relative.organizeByProject,
  );
  const existingRecord = await manager.createWorktree({
    workspaceId: 'ws_one',
    branch: 'main',
    worktreeName: 'feat-existing-root',
  });
  assert.equal(
    existingRecord.absolutePath,
    path.join(existingDirectory, 'repo-one', 'feat-existing-root'),
  );
  assert.equal(await readFile(path.join(existingDirectory, 'notes.txt'), 'utf8'), 'keep my files\n');
  await assert.rejects(readFile(path.join(existingDirectory, '.gitignore'), 'utf8'), { code: 'ENOENT' });

  const absoluteRoot = path.join(tempRoot, 'shared-worktrees');
  const absolute = await update(
    absoluteRoot,
    true,
    existingRelative.worktreeRoot,
    existingRelative.organizeByProject,
  );
  const firstAbsolute = await manager.createWorktree({
    workspaceId: 'ws_one',
    branch: 'main',
    worktreeName: 'feat-absolute-one',
  });
  assert.equal(firstAbsolute.absolutePath, path.join(absolute.worktreeRoot, 'repo-one', 'feat-absolute-one'));
  const secondAbsolute = await manager.createWorktree({
    workspaceId: 'ws_two',
    branch: 'main',
    worktreeName: 'feat-absolute-two',
  });
  assert.equal(secondAbsolute.absolutePath, path.join(absolute.worktreeRoot, 'repo-two', 'feat-absolute-two'));
  await readFile(path.join(firstAbsolute.absolutePath, 'README.md'), 'utf8');
  await readFile(path.join(secondAbsolute.absolutePath, 'README.md'), 'utf8');

  const flat = await update(absoluteRoot, false, absolute.worktreeRoot, absolute.organizeByProject);
  const flatRecord = await manager.createWorktree({
    workspaceId: 'ws_one',
    branch: 'main',
    worktreeName: 'flat-worktree',
  });
  assert.equal(flatRecord.absolutePath, path.join(absolute.worktreeRoot, 'flat-worktree'));
  assert.equal(flatRecord.branch, 'Test-User/flat-worktree');

  await assert.rejects(
    manager.createWorktree({ workspaceId: 'ws_one', branch: 'main', worktreeName: 'flat-worktree' }),
    { code: 'WORKTREE_BRANCH_CONFLICT' },
  );
  for (const invalidName of ['feature/nested', '..', 'bad name', 'CON']) {
    await assert.rejects(
      manager.createWorktree({ workspaceId: 'ws_one', branch: 'main', worktreeName: invalidName }),
      { code: 'WORKTREE_NAME_INVALID' },
    );
  }

  const next = await update('worktrees/next', true, flat.worktreeRoot, flat.organizeByProject);
  await manager.close();
  manager = createWorktreeManager({ dsh, dshHome, worktreePathSettings: settings });
  const records = await manager.listWorktrees({ workspaceId: 'ws_one' });
  for (const record of [defaultRecord, firstRelative, firstAbsolute, flatRecord]) {
    assert.ok(records.some((candidate) => candidate.worktreeId === record.worktreeId));
  }
  assert.ok((await manager.listWorktrees({ workspaceId: 'ws_two' })).some(
    (candidate) => candidate.worktreeId === secondRelative.worktreeId,
  ));
  assert.equal(
    (await git(repoOne, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim(),
    'main',
  );

  // Records created by the previous ID-based layout stay readable under a
  // trusted root after the naming rules change.
  const legacyPath = path.join(absolute.worktreeRoot, 'wt_legacy_layout');
  const legacySidecar = new WorkspaceShardedSidecarRepository({
    dshHome,
    trustedWorktreeRoots: () => settings.trustedRoots(),
  });
  await legacySidecar.upsertWorktree({
    worktreeId: 'wt_legacy_layout',
    workspaceId: 'ws_one',
    absolutePath: legacyPath,
    branch: 'legacy/layout',
    source: 'plugin',
    status: 'active',
  });
  const withLegacy = await manager.listWorktrees({ workspaceId: 'ws_one' });
  assert.ok(withLegacy.some((record) =>
    record.worktreeId === 'wt_legacy_layout' && record.absolutePath === legacyPath));

  const oldAbsolute = withLegacy.find((candidate) => candidate.worktreeId === firstAbsolute.worktreeId);
  assert.ok(oldAbsolute);
  await manager.removeWorktree({
    workspaceId: 'ws_one',
    worktreeId: oldAbsolute.worktreeId,
    mutationToken: oldAbsolute.mutationToken,
  });
  await readFile(path.join(firstRelative.absolutePath, 'README.md'), 'utf8');

  await update(repoOne, true, next.worktreeRoot, next.organizeByProject);
  await assert.rejects(
    manager.createWorktree({ workspaceId: 'ws_one', branch: 'main', worktreeName: 'invalid-root' }),
    { code: 'WORKTREE_PATH_INVALID' },
  );
});

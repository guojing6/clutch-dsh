import path from 'node:path';
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { providerError } from './types.js';
import { sameLexicalPath } from './path-identity.js';

/** Dedicated subpool of DSH's default pool, rooted at the source Git checkout. */
export const workspaceWorktreePool = (root: string): string => path.resolve(root, '.agents', 'worktrees', 'clutch');

/** Resolve the configured storage root; empty keeps the repository-local default. */
export function resolveWorktreeRoot(repositoryRoot: string, configuredRoot: string | undefined): string {
  const setting = configuredRoot?.trim() ?? '';
  if (setting === '') return workspaceWorktreePool(repositoryRoot);
  return path.isAbsolute(setting)
    ? path.resolve(setting)
    : path.resolve(repositoryRoot, setting);
}

export function resolveWorktreeTarget(
  repositoryRoot: string,
  folderName: string,
  configuredRoot: string | undefined,
  organizeByProject = false,
): string {
  const root = resolveWorktreeRoot(repositoryRoot, configuredRoot);
  const base = organizeByProject ? path.join(root, path.basename(repositoryRoot)) : root;
  return path.join(base, folderName);
}

/** One or two path segments directly below a generated pool root. */
function relativeSegments(parent: string, target: string, maxDepth = 2): string[] | undefined {
  const relative = path.relative(path.resolve(parent), path.resolve(target));
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return undefined;
  }
  const parts = relative.split(path.sep);
  if (parts.length > maxDepth || parts.some((part) => part === '' || part === '.' || part === '..')) {
    return undefined;
  }
  return parts;
}

function customRootAncestors(
  repositoryRoot: string,
  root: string,
  target: string,
): readonly string[] {
  const resolvedRoot = path.resolve(root);
  const resolvedRepository = path.resolve(repositoryRoot);
  const ancestors: string[] = [];
  const relative = path.relative(resolvedRepository, resolvedRoot);
  if (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  ) {
    let current = resolvedRepository;
    for (const segment of relative.split(path.sep)) {
      current = path.join(current, segment);
      ancestors.push(current);
    }
  } else {
    ancestors.push(resolvedRoot);
  }
  const underRoot = relativeSegments(resolvedRoot, target, 2);
  if (underRoot === undefined) {
    ancestors.push(path.resolve(target));
    return ancestors;
  }
  let current = resolvedRoot;
  for (const segment of underRoot) {
    current = path.join(current, segment);
    ancestors.push(current);
  }
  return ancestors;
}

export function generatedPathAncestors(
  dshHome: string,
  root: string,
  target: string,
  repositoryRoot = root,
  trustedRoots: readonly string[] = [],
): readonly string[] | undefined {
  const pool = workspaceWorktreePool(repositoryRoot);
  const resolvedTarget = path.resolve(target);
  const defaultParts = relativeSegments(pool, resolvedTarget, 2);
  if (defaultParts !== undefined) {
    const ancestors = [
      path.join(repositoryRoot, '.agents'),
      path.join(repositoryRoot, '.agents', 'worktrees'),
      pool,
    ];
    let current = pool;
    for (const segment of defaultParts) {
      current = path.join(current, segment);
      ancestors.push(current);
    }
    return ancestors;
  }
  const previousPool = path.join(root, '.agents', 'clutch-worktrees');
  const previousParts = relativeSegments(previousPool, resolvedTarget, 2);
  if (previousParts !== undefined) {
    const ancestors = [path.join(root, '.agents'), previousPool];
    let current = previousPool;
    for (const segment of previousParts) {
      current = path.join(current, segment);
      ancestors.push(current);
    }
    return ancestors;
  }
  const legacy = path.resolve(dshHome, 'clutch-dsh-worktree', 'worktree');
  const relative = path.relative(legacy, resolvedTarget);
  const insideWorkspace = path.relative(path.resolve(root), resolvedTarget);
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative) &&
    (insideWorkspace.startsWith(`..${path.sep}`) || insideWorkspace === '..' || path.isAbsolute(insideWorkspace)))
    return [dshHome, path.dirname(legacy), legacy, resolvedTarget];
  for (const trusted of trustedRoots) {
    const resolvedTrusted = path.resolve(trusted);
    if (relativeSegments(resolvedTrusted, resolvedTarget, 2) !== undefined) {
      return customRootAncestors(repositoryRoot, resolvedTrusted, resolvedTarget);
    }
  }
  return undefined;
}

export async function assertGeneratedPath(
  dshHome: string,
  root: string,
  target: string,
  checkTarget = true,
  repositoryRoot = root,
  trustedRoots: readonly string[] = [],
): Promise<void> {
  const ancestors = generatedPathAncestors(dshHome, root, target, repositoryRoot, trustedRoots);
  if (!ancestors) throw providerError('WORKTREE_IDENTITY_CHANGED', 'Worktree path is outside its trusted pool', { targetPath: target });
  for (const ancestor of checkTarget ? ancestors : ancestors.slice(0, -1)) {
    try {
      if ((await lstat(ancestor)).isSymbolicLink())
        throw providerError('WORKTREE_IDENTITY_CHANGED', 'Worktree pool or target is a symlink', { targetPath: target, path: ancestor });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

/** The creator of the shared Forge pool supplies its default ignore rule. */
export async function prepareWorktreePool(
  dshHome: string,
  root: string,
  target: string,
  trustedRoots: readonly string[] = [],
  storageRoot?: string,
): Promise<void> {
  const resolvedTarget = path.resolve(target);
  const defaultPool = workspaceWorktreePool(root);
  const resolvedStorage = storageRoot !== undefined
    ? path.resolve(storageRoot)
    : relativeSegments(defaultPool, resolvedTarget, 2) !== undefined
      ? defaultPool
      : trustedRoots
        .map((trusted) => path.resolve(trusted))
        .find((trusted) => relativeSegments(trusted, resolvedTarget, 2) !== undefined);
  if (resolvedStorage === undefined) return;
  const isDefault = sameLexicalPath(resolvedStorage, defaultPool);
  if (
    !isDefault &&
    !trustedRoots.some((trusted) => sameLexicalPath(path.resolve(trusted), resolvedStorage))
  ) {
    return;
  }
  await assertGeneratedPath(dshHome, root, resolvedTarget, true, root, trustedRoots);
  let freshStorage: boolean;
  try {
    freshStorage = (await readdir(resolvedStorage)).length === 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    freshStorage = true;
  }

  if (isDefault) {
    const shared = path.dirname(defaultPool);
    await mkdir(path.dirname(shared), { recursive: true });
    await assertGeneratedPath(dshHome, root, resolvedTarget, true, root, trustedRoots);
    let createdShared = false;
    try {
      await mkdir(shared);
      createdShared = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    await assertGeneratedPath(dshHome, root, resolvedTarget, true, root, trustedRoots);
    if (createdShared) {
      try {
        await writeFile(path.join(shared, '.gitignore'), '*\n', { flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    await mkdir(defaultPool, { recursive: true });
    await assertGeneratedPath(dshHome, root, resolvedTarget, true, root, trustedRoots);
    const physicalRoot = await realpath(root);
    const physicalPool = await realpath(defaultPool);
    if (!sameLexicalPath(physicalPool, workspaceWorktreePool(physicalRoot))) {
      throw providerError('WORKTREE_IDENTITY_CHANGED', 'Worktree pool escaped its Workspace', {
        targetPath: resolvedTarget,
      });
    }
    const ignore = path.join(defaultPool, '.gitignore');
    try {
      await writeFile(ignore, '*\n', { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if ((await lstat(ignore)).isSymbolicLink() || await readFile(ignore, 'utf8') !== '*\n')
        throw providerError('WORKTREE_STATE_CONFLICT', 'Worktree pool ignore file is not plugin-owned', { path: ignore });
    }
  } else {
    await mkdir(resolvedStorage, { recursive: true });
    await assertGeneratedPath(dshHome, root, resolvedTarget, true, root, trustedRoots);
    const relativeToRepository = path.relative(path.resolve(root), resolvedStorage);
    if (
      relativeToRepository !== '' &&
      relativeToRepository !== '..' &&
      !relativeToRepository.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativeToRepository)
    ) {
      const physicalRepository = await realpath(root);
      const physicalStorage = await realpath(resolvedStorage);
      if (!sameLexicalPath(physicalStorage, path.resolve(physicalRepository, relativeToRepository))) {
        throw providerError('WORKTREE_IDENTITY_CHANGED', 'Worktree pool escaped its repository', {
          targetPath: resolvedTarget,
        });
      }
      if (freshStorage) {
        const ignore = path.join(resolvedStorage, '.gitignore');
        try {
          await writeFile(ignore, '*\n', { flag: 'wx' });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          let link = false;
          try {
            link = (await lstat(ignore)).isSymbolicLink();
          } catch (inspectError) {
            if ((inspectError as NodeJS.ErrnoException).code !== 'ENOENT') throw inspectError;
          }
          if (link) {
            throw providerError('WORKTREE_STATE_CONFLICT', 'Worktree pool ignore file must not be a symlink', {
              path: ignore,
            });
          }
        }
      }
    }
  }
  const targetParent = path.dirname(resolvedTarget);
  if (!sameLexicalPath(targetParent, resolvedStorage)) {
    await mkdir(targetParent, { recursive: true });
  }
  await assertGeneratedPath(dshHome, root, resolvedTarget, true, root, trustedRoots);
}

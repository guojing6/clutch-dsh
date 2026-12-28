import { isSafeBranchName } from './git/branch-name.js';

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu;
const INVALID_FOLDER_CHARACTER = /[<>:"/\\|?*]/u;

/** A Worktree folder is one portable path segment and a valid Git branch component. */
export function isSafeWorktreeName(name: string): boolean {
  if (name.length === 0 || name.length > 128) return false;
  if (name === '.' || name === '..') return false;
  if (name.endsWith('.') || name.endsWith(' ')) return false;
  if (INVALID_FOLDER_CHARACTER.test(name)) return false;
  if ([...name].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 32 || code === 127;
  })) return false;
  if (WINDOWS_RESERVED_NAME.test(name)) return false;
  return isSafeBranchName(name);
}

/** Normalize a Git user name into one branch prefix segment, or omit the prefix. */
export function branchPrefixSegment(userName: string | undefined): string | undefined {
  if (userName === undefined) return undefined;
  const withoutControls = [...userName]
    .filter((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code >= 32 && code !== 127;
    })
    .join('');
  const cleaned = withoutControls
    .trim()
    .replace(/[\s~^:?*[\]\\/]+/gu, '-')
    .replace(/@\{/gu, '-')
    .replace(/\.{2,}/gu, '.')
    .replace(/^[-.]+|[-.]+$/gu, '')
    .replace(/\.lock$/iu, '');
  if (cleaned.length === 0 || cleaned === '@' || cleaned.length > 64) return undefined;
  if (!isSafeBranchName(cleaned) || cleaned.includes('/')) return undefined;
  return cleaned;
}

/** Build the Orca-style branch name for a custom Worktree name. */
export function orcaBranchName(worktreeName: string, gitUserName?: string): string {
  const prefix = branchPrefixSegment(gitUserName);
  return prefix === undefined ? worktreeName : `${prefix}/${worktreeName}`;
}

/** The last branch path segment is the folder name created for a Worktree. */
export function worktreeNameFromBranch(branch: string): string | undefined {
  const leaf = branch.split('/').at(-1)?.trim();
  return leaf && isSafeWorktreeName(leaf) ? leaf : undefined;
}

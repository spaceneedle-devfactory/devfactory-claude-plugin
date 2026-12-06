// Project and repo defaults from the working folder, using the workspace convention
//   ~/projects/<project>/<repo>/...
// (the same layout the `devfactory` CLI owns). Overrides: env DEVFACTORY_PROJECT_ID and DEVFACTORY_REPO.
// Outside the convention and without override nothing is guessed: project-scoped tools ask for `project`.

import os from 'node:os';
import path from 'node:path';

export const ID_RE = /^[A-Za-z0-9._-]+$/;
const RESERVED_REPO_NAMES = new Set(['.devfactory', '.env', '.gitignore', 'devfactory-df.config.json']);

export function isValidId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && ID_RE.test(value) &&
    value !== '.' && value !== '..' && !value.startsWith('-');
}

export function isValidRepo(value) {
  return isValidId(value) && !RESERVED_REPO_NAMES.has(value);
}

function homeDir(env) {
  return (env.DEVFACTORY_HOME || env.HOME || env.USERPROFILE || os.homedir() || '').trim();
}

function fold(p) {
  const n = path.resolve(p);
  return process.platform === 'win32' ? n.toLowerCase() : n;
}

/** {project, repo} for one folder under <home>/projects/<project>/<repo>, nulls when outside the convention. */
export function inferFromFolder(folder, env = process.env) {
  const none = { project: null, repo: null };
  const home = homeDir(env);
  if (!folder || !home) return none;
  const base = fold(path.join(home, 'projects'));
  const target = fold(folder);
  const rel = path.relative(base, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return none;
  const parts = rel.split(path.sep).filter(Boolean);
  const project = parts[0];
  if (!isValidId(project)) return none;
  // Keep the original casing of the folder names (fold() lowercases on Windows).
  const originalRel = path.relative(path.resolve(path.join(home, 'projects')), path.resolve(folder));
  const originalParts = originalRel.split(path.sep).filter(Boolean);
  const repoCandidate = originalParts[1];
  return {
    project: originalParts[0],
    repo: repoCandidate && isValidRepo(repoCandidate) ? repoCandidate : null,
  };
}

/**
 * Resolve the defaults. `folders` are tried in order (first match of the convention wins):
 * the process working directory first, then CLAUDE_PROJECT_DIR when the agent sets it.
 */
export function resolveContext(env = process.env, folders = [process.cwd(), env.CLAUDE_PROJECT_DIR]) {
  const envProject = (env.DEVFACTORY_PROJECT_ID || '').trim();
  const envRepo = (env.DEVFACTORY_REPO || '').trim();
  let project = isValidId(envProject) ? envProject : null;
  let repo = isValidRepo(envRepo) ? envRepo : null;
  let source = project ? 'env' : null;
  if (!project || !repo) {
    for (const folder of folders) {
      const inferred = inferFromFolder(folder, env);
      if (!inferred.project) continue;
      if (!project) {
        project = inferred.project;
        source = 'folder';
        if (!repo) repo = inferred.repo;
      } else if (!repo && project === inferred.project) {
        repo = inferred.repo;
      }
      break;
    }
  }
  return { project, repo, source };
}

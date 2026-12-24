import { randomUUID } from 'node:crypto';

const GITHUB_HOSTS = new Set(['github.com', 'www.github.com']);

export function parseWatchInput(raw) {
  const input = String(raw ?? '').trim();
  if (!input) {
    return invalid('Enter a GitHub pull request URL, repository URL, or owner/repo.');
  }

  const ownerRepo = input.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/);
  if (ownerRepo) {
    return repoTarget(ownerRepo[1], ownerRepo[2]);
  }

  let url;
  try {
    url = new URL(input.includes('://') ? input : `https://${input}`);
  } catch {
    return invalid('That value is not a valid GitHub URL.');
  }

  if (!GITHUB_HOSTS.has(url.hostname.toLowerCase())) {
    return invalid('Only github.com pull request and repository URLs are accepted.');
  }

  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 2) {
    return invalid('That GitHub URL is missing an owner and repository.');
  }

  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  if (!isName(owner) || !isName(repo)) {
    return invalid('That GitHub URL has an invalid owner or repository name.');
  }

  if (parts.length === 2) {
    return repoTarget(owner, repo);
  }

  if (parts[2] === 'pull' && parts[3] && /^\d+$/.test(parts[3]) && parts.length <= 4) {
    const number = Number(parts[3]);
    return {
      ok: true,
      target: {
        kind: 'pull',
        repo: `${owner}/${repo}`.toLowerCase(),
        number,
        url: `https://github.com/${owner}/${repo}/pull/${number}`,
      },
    };
  }

  return invalid('Enter a repository URL or a pull request URL such as https://github.com/owner/repo/pull/123.');
}

export function targetKey(target) {
  return target.kind === 'pull'
    ? `pull:${target.repo.toLowerCase()}#${target.number}`
    : `repo:${target.repo.toLowerCase()}`;
}

export function isWatchedTarget(targets, { repo, number } = {}) {
  const repoName = String(repo || '').toLowerCase();
  if (!repoName) return false;
  if ((targets ?? []).some((target) => target.kind === 'repo' && target.repo === repoName)) {
    return true;
  }
  if (number == null) return false;
  return (targets ?? []).some((target) =>
    target.kind === 'pull'
    && target.repo === repoName
    && Number(target.number) === Number(number),
  );
}

export function watchedRepoNames(targets) {
  return [...new Set((targets ?? []).map((target) => target.repo))];
}

export function createWatchTargetStore({ store, seedRepos = [], now = () => new Date().toISOString() }) {
  function list() {
    return store.snapshot().watchTargets ?? [];
  }

  async function seed() {
    if (!seedRepos.length) return list();
    await store.mutate((state) => {
      state.watchTargets = state.watchTargets ?? [];
      state.removedSeedRepos = state.removedSeedRepos ?? [];
      for (const repo of seedRepos) {
        const normalized = String(repo).toLowerCase();
        if (state.removedSeedRepos.includes(normalized)) continue;
        if (state.watchTargets.some((target) => target.kind === 'repo' && target.repo === normalized)) continue;
        state.watchTargets.push({
          id: randomUUID(),
          kind: 'repo',
          repo: normalized,
          url: `https://github.com/${normalized}`,
          source: 'seed',
          addedAt: now(),
        });
      }
      return state.watchTargets;
    });
    return list();
  }

  async function add(raw) {
    const parsed = parseWatchInput(raw);
    if (!parsed.ok) {
      const error = new Error(parsed.error);
      error.status = 400;
      throw error;
    }

    const added = await store.mutate((state) => {
      state.watchTargets = state.watchTargets ?? [];
      state.removedSeedRepos = (state.removedSeedRepos ?? []).filter((repo) => repo !== parsed.target.repo);
      const key = targetKey(parsed.target);
      const existing = state.watchTargets.find((target) => targetKey(target) === key);
      if (existing) return { target: existing, created: false };
      const target = {
        id: randomUUID(),
        ...parsed.target,
        source: 'page',
        addedAt: now(),
      };
      state.watchTargets.push(target);
      return { target, created: true };
    });
    return added;
  }

  async function remove(id) {
    const removed = await store.mutate((state) => {
      state.watchTargets = state.watchTargets ?? [];
      const index = state.watchTargets.findIndex((target) => target.id === id);
      if (index < 0) {
        const error = new Error('Watch target not found');
        error.status = 404;
        throw error;
      }
      const [target] = state.watchTargets.splice(index, 1);
      if (target.source === 'seed' && target.kind === 'repo') {
        state.removedSeedRepos = [...new Set([...(state.removedSeedRepos ?? []), target.repo])];
      }
      return target;
    });
    return removed;
  }

  return { list, seed, add, remove };
}

function repoTarget(owner, repo) {
  const full = `${owner}/${repo}`.toLowerCase();
  return {
    ok: true,
    target: {
      kind: 'repo',
      repo: full,
      url: `https://github.com/${full}`,
    },
  };
}

function invalid(error) {
  return { ok: false, error };
}

function isName(value) {
  return /^[A-Za-z0-9_.-]+$/.test(value);
}

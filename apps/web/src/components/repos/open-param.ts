/** The search param that lists the expanded repository cards on /repos. An empty `open=` is kept so a reload with every card closed stays closed. */
export const OPEN_PARAM = "open";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The expanded cards: the explicit `open` list when the URL has one, otherwise `fallback` (the repository an action touched and the first that needs attention). */
export function openReposOf(params: URLSearchParams, fallback: readonly string[]): string[] {
  return params.has(OPEN_PARAM) ? params.getAll(OPEN_PARAM).filter(Boolean) : [...fallback];
}

export const isOpenIn = (open: readonly string[], repo: string) => open.some((candidate) => same(candidate, repo));

/** The params after `repo` is opened or closed. The result always carries an explicit `open` list, so it no longer depends on `fallback`. */
export function withRepoOpen(params: URLSearchParams, fallback: readonly string[], repo: string, open: boolean): URLSearchParams {
  const rest = openReposOf(params, fallback).filter((candidate) => !same(candidate, repo));
  const next = new URLSearchParams(params);
  next.delete(OPEN_PARAM);
  const list = open ? [...rest, repo] : rest;
  if (list.length === 0) next.set(OPEN_PARAM, "");
  for (const name of list) next.append(OPEN_PARAM, name);
  return next;
}

/** The repository's card on /repos, opened, where its sandbox size and the rest of its settings are. */
export const repoSettingsPath = (repo: string): string => `/repos?${new URLSearchParams([[OPEN_PARAM, repo]])}`;

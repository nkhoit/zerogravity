const BUILD: string | undefined = import.meta.env.VITE_BUILD_SHA;
const KEY = 'zerogravity.builds';

/** Notes a build for this session. False if it already ran or was tried, or if notes cannot be kept. */
function firstTime(sha: string): boolean {
  try {
    const seen = (sessionStorage.getItem(KEY) ?? '').split(' ');
    if (seen.includes(sha)) return false;
    sessionStorage.setItem(KEY, [...seen, sha].join(' '));
    return true;
  } catch { return false; }
}

/**
 * Loads the newest deployment when this copy is an old one. Phones bring back a page from memory, or from an old cached
 * entry page, without asking the server, whatever the cache headers say.
 * `idle` says whether a reload would interrupt anything. Call the returned function whenever that becomes true.
 */
export function watchForUpdate(idle: () => boolean): () => void {
  if (!BUILD) return () => {};
  // Servers may briefly disagree after a deployment, and that must not send a new copy back to an old one.
  firstTime(BUILD);
  let busy = false;
  const check = async (again: boolean) => {
    if (busy || document.hidden || !idle()) return;
    busy = true;
    try {
      // Resolve against the stable launch URL, not the versioned asset base.
      const r = await fetch(new URL('./build.txt', location.href), { cache: 'no-store', signal: AbortSignal.timeout(5000) });
      const sha = r.ok ? (await r.text()).trim() : '';
      if (/^[0-9a-f]{40}$/.test(sha) && sha !== BUILD && idle() && firstTime(sha)) {
        // A new address gets past a cached entry page.
        const url = new URL(location.href);
        url.searchParams.set('v', sha);
        location.replace(url);
      }
    } catch {
      // A phone that has just woken up is often not connected yet.
      if (again) setTimeout(() => void check(false), 3000);
    } finally { busy = false; }
  };
  const now = () => void check(true);
  document.addEventListener('visibilitychange', now);
  window.addEventListener('pageshow', now);
  now();
  return now;
}

// One anonymous launch per page, only on the arcade. Never block play on analytics.
let launched = false;
export function arcadeLaunch() {
  if (launched || typeof window === 'undefined' || window.location.origin !== 'https://games.khoit.dev') return;
  launched = true;
  const script = document.createElement('script');
  script.src = '/play-stats.js';
  script.dataset.build = import.meta.env.VITE_BUILD_SHA ?? '';
  script.referrerPolicy = 'no-referrer';
  document.head.append(script);
}

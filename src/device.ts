const ua = navigator.userAgent;

/** iPadOS introduces itself as a Mac, but no Mac has a touch screen. */
export const IOS = /iPhone|iPod|iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
/** Phones and tablets: smaller downloads and textures, touch-first menus. */
export const MOBILE = IOS || /Android/.test(ua);
/** Opened from the home screen, without browser bars. */
export const STANDALONE = matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || (navigator as { standalone?: boolean }).standalone === true;
/** Whether a finger is the main way to point at this screen. */
export const TOUCH_FIRST = matchMedia('(pointer: coarse)').matches;

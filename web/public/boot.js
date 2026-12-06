// Before the first paint: the start-up screen in the light or dark the app last showed, when that
// was a choice and not the device's own (src/app/theme/themeMode.ts keeps it under this name; the
// screen's CSS is src/app/layout/bootScreen.ts). A file, not inline: the page's CSP allows no
// inline script.
try {
  const mode = localStorage.getItem('pecklist.themeMode');
  if (mode === 'light' || mode === 'dark') {
    document.documentElement.setAttribute('data-boot-theme', mode);
  }
} catch {
  // No storage (a private window): the device's light or dark it is.
}
// In the Android app: the start-up mark in the middle of the screen, where the phone's launch screen
// draws it, not in the middle of the page between the system bars (the shell's LaunchPlace says how
// far, in CSS px), so the hand-over from one to the other doesn't move it.
{
  const nudge = window.pecklistLaunchNudge;
  if (typeof nudge === 'number' && Number.isFinite(nudge) && Math.abs(nudge) < 200) {
    document.documentElement.style.setProperty('--pl-launch-nudge', `${nudge}px`);
  }
}

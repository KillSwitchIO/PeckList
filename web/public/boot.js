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

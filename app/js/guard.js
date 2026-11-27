// Refuse to show the app inside another site's frame (clickjacking). GitHub Pages
// can't send the frame-ancestors header, so the page stays hidden until this check passes.
if (window.top === window.self) {
  document.documentElement.classList.add('unframed');
} else {
  try {
    window.top.location.replace(window.location.href);
  } catch {
    /* sandboxed frame: stay hidden */
  }
  throw new Error('Sextant will not run inside a frame.');
}

// Runs before the first paint, so a saved dark theme does not flash white.
// Keep the key and color in step with src/Theme.tsx. A file, because the CSP allows no inline script.
try {
  if (localStorage.getItem('sori:theme') === 'aurora') {
    document.documentElement.dataset.theme = 'aurora'
    document.querySelector('meta[name="theme-color"]').content = '#090f1b'
  }
} catch {
  // Storage may be disabled. The picker still works for this tab.
}

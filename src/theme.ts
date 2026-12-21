// The same behavior and saved choice as ThemeControl.astro in dxd-2026.
const root = document.documentElement;
const device = matchMedia("(prefers-color-scheme: dark)");
const toggle = document.querySelector("[data-theme-toggle]") as HTMLButtonElement;
const meta = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement;

const isDark = () => (root.dataset.theme ? root.dataset.theme === "dark" : device.matches);

function sync() {
  toggle.setAttribute("aria-pressed", String(isDark()));
  toggle.title = isDark() ? "Switch to light mode" : "Switch to dark mode";
  meta.content = isDark() ? "#090909" : "#f8f9f8";
}

function apply(theme: string | null) {
  if (theme === "light" || theme === "dark") root.dataset.theme = theme;
  else delete root.dataset.theme;
  sync();
}

toggle.addEventListener("click", () => {
  const theme = isDark() ? "light" : "dark";
  apply(theme);
  try {
    localStorage.setItem("dxd_theme", theme);
  } catch {
    // The current page can still switch themes.
  }
});
device.addEventListener("change", sync);
window.addEventListener("storage", ({ key, newValue }) => {
  if (key === "dxd_theme" || key === null) apply(newValue);
});
sync();

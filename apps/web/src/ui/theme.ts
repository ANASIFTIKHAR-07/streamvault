/**
 * theme.ts: dark by default (video looks best on it), light if the system asks for it,
 * or whatever the person picked. Only the choice is stored, never anything personal.
 */
import { useEffect, useState } from "react";

export type Theme = "dark" | "light";
const KEY = "sv-theme";
const systemTheme = (): Theme => (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
const stored = (): Theme | null => {
  const value = localStorage.getItem(KEY);
  return value === "dark" || value === "light" ? value : null;
};

/** Set before React starts, so the page never flashes the wrong colours. */
export function applyStoredTheme(): void {
  const theme = stored();
  if (theme) document.documentElement.dataset.theme = theme;
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => stored() ?? systemTheme());
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: light)");
    const follow = () => !stored() && setTheme(systemTheme());
    media.addEventListener("change", follow);
    return () => media.removeEventListener("change", follow);
  }, []);
  const toggle = () => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    localStorage.setItem(KEY, next);
    document.documentElement.dataset.theme = next;
    setTheme(next);
  };
  return { theme, toggle };
}

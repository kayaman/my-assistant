import { useState } from 'react';
import { useT } from '../i18n';
import { loadTheme, setTheme, type ThemeMode, type ThemePrefs, toggleMode } from '../theme';

function systemDark(): boolean {
  return (
    typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches === true
  );
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * The sun/moon button of the redesign: shows the sun at night (click for day) and the moon by day.
 * In the app, Workspace owns the preferences and passes `prefs` + `onChange`, so Settings →
 * Appearance stays in step. On the landing page it reads and writes `notes.theme` itself.
 */
export function ThemeToggle({
  prefs,
  onChange,
}: {
  prefs?: ThemePrefs;
  onChange?: (next: ThemePrefs) => void;
}) {
  const { t } = useT();
  const [own, setOwn] = useState<ThemePrefs>(() => loadTheme(storage()));
  const current = prefs ?? own;
  const dark = toggleMode(current.mode, systemDark()) === 'light';
  const flip = () => {
    const mode: ThemeMode = toggleMode(current.mode, systemDark());
    const next = { ...current, mode };
    if (onChange) onChange(next);
    else {
      setOwn(next);
      setTheme(next);
    }
  };
  return (
    <button
      type="button"
      className="theme-toggle"
      aria-label={dark ? t('common.theme.toLight') : t('common.theme.toDark')}
      onClick={flip}
    >
      {dark ? (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2.5v2M12 19.5v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2.5 12h2M19.5 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      ) : (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
        </svg>
      )}
    </button>
  );
}

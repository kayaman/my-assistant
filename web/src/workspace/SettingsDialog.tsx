import { dailyNotePath, type NoteMeta, type VaultSettings, type VaultSummary } from '@notes/core';
import { useId, useState } from 'react';
import { templatesIn } from '../daily';
import { type LocalePref, setLocalePref, useLocalePref, useT } from '../i18n';
import { OFFLINE_HINT } from '../offline/ui';
import { FONT_SIZES, type FontSize, PENS, type ThemeMode, type ThemePrefs } from '../theme';
import { Modal } from '../ui/Modal';
import { ConnectClaude, type McpConfig, mcpConfig } from './ConnectClaude';

const MODES: ThemeMode[] = ['system', 'light', 'dark'];
const LANGS: LocalePref[] = ['system', 'en', 'pt-BR'];

export function AppearanceSection({
  prefs,
  onChange,
}: {
  prefs: ThemePrefs;
  onChange: (next: ThemePrefs) => void;
}) {
  const { t } = useT();
  const lang = useLocalePref();
  return (
    <section className="settings-section" aria-labelledby="set-appearance">
      <h3 id="set-appearance">{t('common.appearance')}</h3>
      <fieldset className="seg">
        <legend>{t('common.language')}</legend>
        {LANGS.map((l) => (
          <label key={l} className="seg-opt">
            <input
              type="radio"
              name="locale"
              value={l}
              checked={lang === l}
              onChange={() => setLocalePref(l)}
            />
            <span lang={l === 'system' ? undefined : l}>{t(`common.language.${l}`)}</span>
          </label>
        ))}
      </fieldset>
      <fieldset className="seg">
        <legend>{t('common.theme')}</legend>
        {MODES.map((m) => (
          <label key={m} className="seg-opt">
            <input
              type="radio"
              name="theme-mode"
              value={m}
              checked={prefs.mode === m}
              onChange={() => onChange({ ...prefs, mode: m })}
            />
            <span>{t(`common.theme.${m}`)}</span>
          </label>
        ))}
      </fieldset>
      <fieldset className="swatches">
        <legend>{t('common.highlighter')}</legend>
        {PENS.map((p) => (
          <label
            key={p.id}
            className="swatch"
            title={t(`common.pen.${p.id}`)}
            style={{ '--sw': p.color } as React.CSSProperties}
          >
            <input
              type="radio"
              name="pen"
              value={p.id}
              checked={prefs.pen === p.id}
              onChange={() => onChange({ ...prefs, pen: p.id })}
            />
            <span className="sr-only">{t(`common.pen.${p.id}`)}</span>
          </label>
        ))}
      </fieldset>
      <fieldset className="seg">
        <legend>{t('common.noteTextSize')}</legend>
        {(Object.keys(FONT_SIZES) as FontSize[]).map((s) => (
          <label key={s} className="seg-opt">
            <input
              type="radio"
              name="font-size"
              value={s}
              checked={prefs.fontSize === s}
              onChange={() => onChange({ ...prefs, fontSize: s })}
            />
            <span>{t(`common.size.${s}`)}</span>
          </label>
        ))}
      </fieldset>
    </section>
  );
}

/** Owner-only: daily notes and templates, saved with PATCH /api/vaults/{id}. */
export function VaultSettingsForm({
  vault,
  notes,
  now = new Date(),
  offline = false,
  onSave,
}: {
  vault: VaultSummary;
  notes: readonly Pick<NoteMeta, 'id' | 'path'>[];
  now?: Date;
  /** M10: saving needs the server. */
  offline?: boolean;
  /** Resolves with an error message to show, or undefined when saved. */
  onSave: (settings: VaultSettings) => Promise<string | undefined>;
}) {
  const [s, setS] = useState<VaultSettings>(vault.settings);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});
  const ids = { folder: useId(), format: useId(), tpl: useId(), tplFolder: useId() };
  const set = (patch: Partial<VaultSettings>) => {
    setS((cur) => ({ ...cur, ...patch }));
    setMsg({});
  };
  const templates = templatesIn(notes, s.templatesFolder);
  const format = s.dailyFormat.trim();
  const preview = format ? dailyNotePath({ ...s, dailyFormat: format }, now) : '';

  return (
    <form
      className="settings-section"
      aria-labelledby="set-vault"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!format) {
          setMsg({ error: 'Enter a date format, like YYYY-MM-DD.' });
          return;
        }
        setBusy(true);
        const err = await onSave({ ...s, dailyFormat: format });
        setBusy(false);
        setMsg(err ? { error: err } : { ok: 'Saved.' });
      }}
    >
      <h3 id="set-vault">“{vault.name}” library</h3>
      <p className="field-hint">These apply to everyone in this library.</p>
      <label className="field" htmlFor={ids.folder}>
        <span>Daily notes folder</span>
        <input
          id={ids.folder}
          value={s.dailyFolder}
          placeholder="Library root"
          autoComplete="off"
          onChange={(e) => set({ dailyFolder: e.target.value })}
        />
      </label>
      <label className="field" htmlFor={ids.format}>
        <span>Daily note name</span>
        <input
          id={ids.format}
          value={s.dailyFormat}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => set({ dailyFormat: e.target.value })}
        />
      </label>
      <p className="field-hint">
        YYYY year, MM month, DD day, dddd weekday; text in [brackets] is kept as is. Today’s note:{' '}
        <code>{preview || '—'}</code>
      </p>
      <label className="field" htmlFor={ids.tplFolder}>
        <span>Templates folder</span>
        <input
          id={ids.tplFolder}
          value={s.templatesFolder}
          placeholder="Library root"
          autoComplete="off"
          onChange={(e) => set({ templatesFolder: e.target.value })}
        />
      </label>
      <label className="field" htmlFor={ids.tpl}>
        <span>Daily note template</span>
        <select
          id={ids.tpl}
          value={s.dailyTemplate ?? ''}
          // '' clears the template on the server (undefined would be dropped from the JSON).
          onChange={(e) => set({ dailyTemplate: e.target.value })}
        >
          <option value="">No template</option>
          {templates.map((t) => (
            <option key={t.id} value={t.path}>
              {t.path.slice(t.path.lastIndexOf('/') + 1).replace(/\.md$/i, '')}
            </option>
          ))}
          {s.dailyTemplate && !templates.some((t) => t.path === s.dailyTemplate) && (
            <option value={s.dailyTemplate}>{s.dailyTemplate} (missing)</option>
          )}
        </select>
      </label>
      <p className="field-hint">
        Templates can use {'{{date}}'}, {'{{date:dddd D MMMM}}'}, {'{{time}}'} and {'{{title}}'}.
      </p>
      {msg.error && (
        <p className="field-error" role="alert">
          {msg.error}
        </p>
      )}
      <div className="modal-actions">
        {msg.ok && (
          <span className="settings-ok" role="status">
            {msg.ok}
          </span>
        )}
        {offline && <span className="field-hint">{OFFLINE_HINT}</span>}
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || offline}
          title={offline ? OFFLINE_HINT : undefined}
        >
          Save library settings
        </button>
      </div>
    </form>
  );
}

export type SettingsTab = 'general' | 'connect';

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'connect', label: 'Connect AI' },
];

export function SettingsDialog({
  prefs,
  onTheme,
  vault,
  notes,
  onSaveVault,
  offline = false,
  mcp = mcpConfig(import.meta.env),
  initialTab = 'general',
  onClose,
}: {
  prefs: ThemePrefs;
  onTheme: (next: ThemePrefs) => void;
  /** Set only for owners: the vault section is theirs alone. */
  vault: VaultSummary | undefined;
  notes: readonly NoteMeta[];
  /** Resolves with an error to show; on success the caller closes the dialog and says so. */
  onSaveVault: (settings: VaultSettings) => Promise<string | undefined>;
  offline?: boolean;
  /** The MCP server for Claude; defaults to the build env, hidden when it isn't set. */
  mcp?: McpConfig;
  /** The tab shown first (the Connect AI tab is there only when `mcp` is set). */
  initialTab?: SettingsTab;
  onClose: () => void;
}) {
  const tabs = mcp ? TABS : TABS.filter((t) => t.id !== 'connect');
  const [tab, setTab] = useState<SettingsTab>(
    tabs.some((t) => t.id === initialTab) ? initialTab : 'general',
  );
  const base = useId();
  const tabId = (t: SettingsTab) => `${base}-tab-${t}`;
  const panelId = `${base}-panel`;
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const i = tabs.findIndex((t) => t.id === tab);
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    if (!next) return;
    setTab(next.id);
    document.getElementById(tabId(next.id))?.focus();
  };
  const content =
    tab === 'connect' && mcp ? (
      <ConnectClaude config={mcp} offline={offline} />
    ) : (
      <>
        <AppearanceSection prefs={prefs} onChange={onTheme} />
        {vault && (
          <VaultSettingsForm vault={vault} notes={notes} offline={offline} onSave={onSaveVault} />
        )}
      </>
    );
  return (
    <Modal title="Settings" onClose={onClose} className="settings-dialog">
      {tabs.length > 1 && (
        <div className="settings-tabs" role="tablist" aria-label="Settings" onKeyDown={onKey}>
          {tabs.map((t) => (
            <button
              key={t.id}
              id={tabId(t.id)}
              type="button"
              role="tab"
              className="settings-tab"
              aria-selected={tab === t.id}
              aria-controls={panelId}
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      {tabs.length > 1 ? (
        <div id={panelId} role="tabpanel" aria-labelledby={tabId(tab)}>
          {content}
        </div>
      ) : (
        content
      )}
      {(!vault || tab === 'connect') && (
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Done
          </button>
        </div>
      )}
    </Modal>
  );
}

import { getLocale, setLocalePref, useT } from '../i18n';
import { toggleLocale } from '../i18n/locale';

/**
 * The EN/PT button beside the sun/moon one: shows the language you'd switch to ("PT" while the
 * page is in English) and pins it. Settings → Appearance offers "System" again.
 */
export function LocaleToggle() {
  const { t } = useT();
  return (
    <button
      type="button"
      className="locale-toggle"
      aria-label={t('common.locale.toggle')}
      title={t('common.locale.toggle')}
      lang={getLocale() === 'en' ? 'pt-BR' : 'en'}
      onClick={() => setLocalePref(toggleLocale(getLocale()))}
    >
      {t('common.locale.short')}
    </button>
  );
}

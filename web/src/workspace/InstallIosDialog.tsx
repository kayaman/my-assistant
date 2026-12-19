/**
 * iPhone and iPad have no install prompt for web apps: Safari adds them to the Home Screen from
 * its Share menu. This says how, in the words Safari itself uses.
 */
import { BRAND } from '@notes/core';
import { useT } from '../i18n';
import { Modal } from '../ui/Modal';

export function InstallIosDialog({ onClose }: { onClose: () => void }) {
  const { t, tx } = useT();
  return (
    <Modal title={t('dialogs.installIos.title', { brand: BRAND })} onClose={onClose}>
      <ol className="install-steps">
        <li>
          {tx('dialogs.installIos.1', {
            share: <strong>{t('dialogs.installIos.share')}</strong>,
          })}
        </li>
        <li>
          {tx('dialogs.installIos.2', {
            add: <strong>{t('dialogs.installIos.addHome')}</strong>,
          })}
        </li>
        <li>
          {tx('dialogs.installIos.3', {
            add: <strong>{t('dialogs.installIos.add')}</strong>,
            brand: BRAND,
          })}
        </li>
      </ol>
      <div className="modal-actions">
        <button type="button" className="btn btn-primary" onClick={onClose}>
          {t('common.done')}
        </button>
      </div>
    </Modal>
  );
}

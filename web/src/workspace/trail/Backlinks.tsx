/** "Linked from N notes" at the bottom of a column (was the right panel's list). */
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { useT } from '../../i18n';

export function Backlinks({
  vaultId,
  noteId,
  offline,
  onOpen,
}: {
  vaultId: string;
  noteId: string;
  offline: boolean;
  onOpen: (id: string) => void;
}) {
  const { t, tn } = useT();
  const q = useQuery({
    queryKey: ['backlinks', vaultId, noteId],
    queryFn: () => api.backlinks(vaultId, noteId),
    enabled: !offline && !noteId.startsWith('tmp-'),
  });
  const notes = q.data?.notes;
  const heading = notes
    ? notes.length === 0
      ? t('note.backlinks.none')
      : tn('note.backlinks.count', notes.length)
    : t('note.backlinks.heading');
  return (
    <footer className="column-foot">
      <h2>{heading}</h2>
      {offline && !notes ? (
        <p className="panel-note">{t('note.backlinks.offline')}</p>
      ) : q.error ? (
        <p className="panel-note" role="alert">
          {t('note.backlinks.failed')}
        </p>
      ) : !notes ? (
        noteId.startsWith('tmp-') ? (
          <p className="panel-note">{t('note.backlinks.unsynced')}</p>
        ) : (
          <p className="panel-note">{t('common.loading')}</p>
        )
      ) : notes.length === 0 ? (
        <p className="panel-note">{t('note.backlinks.empty')}</p>
      ) : (
        <ul className="backlinks">
          {notes.map((n) => (
            <li key={n.id}>
              <a
                href={`#${n.id}`}
                className="backlink"
                onClick={(e) => {
                  e.preventDefault();
                  onOpen(n.id);
                }}
              >
                <span>{n.title}</span>
                {n.path.includes('/') && <small>{n.path.slice(0, n.path.lastIndexOf('/'))}</small>}
              </a>
            </li>
          ))}
        </ul>
      )}
    </footer>
  );
}

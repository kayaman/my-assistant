/** "Linked from N notes" at the bottom of a column (was the right panel's list). */
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';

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
  const q = useQuery({
    queryKey: ['backlinks', vaultId, noteId],
    queryFn: () => api.backlinks(vaultId, noteId),
    enabled: !offline && !noteId.startsWith('tmp-'),
  });
  const notes = q.data?.notes;
  const heading = notes
    ? notes.length === 0
      ? 'Not linked from other notes'
      : `Linked from ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`
    : 'Linked from';
  return (
    <footer className="column-foot">
      <h2>{heading}</h2>
      {offline && !notes ? (
        <p className="panel-note">Backlinks show up when you’re online.</p>
      ) : q.error ? (
        <p className="panel-note" role="alert">
          Couldn’t load backlinks.
        </p>
      ) : !notes ? (
        noteId.startsWith('tmp-') ? (
          <p className="panel-note">Backlinks show up once this note has synced.</p>
        ) : (
          <p className="panel-note">Loading…</p>
        )
      ) : notes.length === 0 ? (
        <p className="panel-note">No other note links here yet.</p>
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

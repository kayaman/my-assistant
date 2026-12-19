/**
 * A note rendered read-only (the live preview without editing): the trail's other open
 * columns. Links are still followable through `links`. Loads local first, like the editor.
 */
import type { Extension } from '@codemirror/state';
import { useQuery } from '@tanstack/react-query';
import { Editor } from '../../editor/Editor';
import type { LinkContext } from '../../editor/livePreview';
import { useT } from '../../i18n';
import type { SyncEngine } from '../../offline/sync';

export const noteViewKey = (vaultId: string | undefined, noteId?: string) =>
  noteId ? ['noteView', vaultId, noteId] : ['noteView', vaultId];

export function ReadView({
  vaultId,
  noteId,
  sync,
  links,
  linksKey,
  extensions,
}: {
  vaultId: string;
  noteId: string;
  sync: Pick<SyncEngine, 'loadNote'>;
  links: LinkContext;
  linksKey: unknown;
  extensions?: Extension[];
}) {
  const { t } = useT();
  const q = useQuery({
    queryKey: noteViewKey(vaultId, noteId),
    queryFn: () => sync.loadNote(vaultId, noteId),
    networkMode: 'always',
  });
  if (q.isError) {
    return (
      <div className="pane-message" role="alert">
        <h2>{t('note.read.openFailed')}</h2>
        <button type="button" className="btn" onClick={() => q.refetch()}>
          {t('common.retry')}
        </button>
      </div>
    );
  }
  const note = q.data?.note;
  if (!note) {
    return (
      <div className="note-loading" aria-busy="true">
        <span className="sr-only">{t('note.pane.loading')}</span>
      </div>
    );
  }
  return (
    <article className="note-page note-read">
      <h1 className="note-title note-title-static">{note.title}</h1>
      <Editor
        key={`${note.version}:${note.body.length}`}
        initialDoc={note.body}
        readOnly
        links={links}
        linksKey={linksKey}
        onChange={() => {}}
        label={t('note.pane.textLabel', { title: note.title })}
        extensions={extensions}
      />
    </article>
  );
}

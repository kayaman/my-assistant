/**
 * M9 public note page, /p/<token>: no sign-in, no tokens, no OIDC code. App renders it before
 * anything touches auth. The note is shown through the same CodeMirror live preview, read-only,
 * with wikilinks as plain text and embedded images served by the public file route.
 */
import { BRAND, type PublicNote } from '@notes/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, NotFoundError } from '../api';
import { Editor } from '../editor/Editor';
import { embeds } from '../editor/embeds';
import type { LinkContext } from '../editor/livePreview';
import { useT } from '../i18n';
import { publicFileContext } from './publicFiles';

export type PublicState =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'error'; message: string }
  | { kind: 'note'; note: PublicNote };

const plainLinks: LinkContext = {
  notes: () => [],
  resolve: () => undefined,
  open: () => {},
  tag: () => {},
  plain: true,
};

export function PublicNoteView({ token, state }: { token: string; state: PublicState }) {
  const { t, tx, locale } = useT();
  const linkRef = useRef(plainLinks);
  const fileRef = useRef(publicFileContext(token));
  const extensions = useMemo(() => [embeds(fileRef)], []);
  const title =
    state.kind === 'note'
      ? state.note.title
      : state.kind === 'missing'
        ? t('landing.public.unavailableTitle')
        : BRAND;

  return (
    <div className="public-page">
      <title>{title}</title>
      <meta name="robots" content="noindex" />
      {state.kind === 'loading' ? (
        <div className="note-loading" aria-busy="true">
          <span className="sr-only">{t('common.loading')}</span>
        </div>
      ) : state.kind === 'missing' ? (
        <div className="pane-message" role="alert">
          <h2>{t('landing.public.missing')}</h2>
          <p>{t('landing.public.missingBody')}</p>
        </div>
      ) : state.kind === 'error' ? (
        <div className="pane-message" role="alert">
          <h2>{t('landing.public.error')}</h2>
          <p>{state.message}</p>
          <button type="button" className="btn" onClick={() => location.reload()}>
            {t('common.retry')}
          </button>
        </div>
      ) : (
        <article className="note-page public-note">
          <h1 className="note-title note-title-static">{state.note.title}</h1>
          <p className="public-updated">
            {tx('landing.public.updated', {
              date: (
                <time dateTime={state.note.updatedAt}>
                  {new Date(state.note.updatedAt).toLocaleDateString(locale, {
                    dateStyle: 'long',
                  })}
                </time>
              ),
            })}
          </p>
          <Editor
            initialDoc={state.note.body}
            readOnly
            links={linkRef.current}
            linksKey={token}
            onChange={() => {}}
            label={t('landing.public.noteText', { title: state.note.title })}
            extensions={extensions}
          />
        </article>
      )}
      <footer className="public-footer">{t('landing.public.footer', { brand: BRAND })}</footer>
    </div>
  );
}

export function PublicPage({ token }: { token: string }) {
  const [state, setState] = useState<PublicState>({ kind: 'loading' });
  useEffect(() => {
    let live = true;
    api.publicNote(token).then(
      (note) => live && setState({ kind: 'note', note }),
      (e: unknown) =>
        live &&
        setState(
          e instanceof NotFoundError
            ? { kind: 'missing' }
            : { kind: 'error', message: e instanceof Error ? e.message : String(e) },
        ),
    );
    return () => {
      live = false;
    };
  }, [token]);
  return <PublicNoteView token={token} state={state} />;
}

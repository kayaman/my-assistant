import { useId, useState } from 'react';
import { Modal } from '../ui/Modal';

export const publicUrl = (origin: string, token: string) =>
  `${origin}/p/${encodeURIComponent(token)}`;

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function PublishPanel({
  title,
  url,
  canEdit,
  onPublish,
  onUnpublish,
}: {
  title: string;
  /** Set while the note is published. */
  url: string | undefined;
  canEdit: boolean;
  onPublish: () => Promise<void>;
  onUnpublish: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});
  const inputId = useId();
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setMsg({});
    try {
      await f();
    } catch (e) {
      setMsg({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  if (!url) {
    return (
      <>
        <p className="modal-text">
          Anyone with the link will be able to read “{title}”, without signing in. Links to other
          notes show as plain text. Search engines are asked not to index it.
        </p>
        {msg.error && (
          <p className="field-error" role="alert">
            {msg.error}
          </p>
        )}
        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !canEdit}
            onClick={() => void run(onPublish)}
          >
            Publish
          </button>
        </div>
      </>
    );
  }
  return (
    <>
      <p className="modal-text">
        “{title}” is published. Anyone with this link can read its current text.
      </p>
      <label className="field" htmlFor={inputId}>
        <span>Public link</span>
        <input id={inputId} value={url} readOnly onFocus={(e) => e.currentTarget.select()} />
      </label>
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
        {canEdit && (
          <button
            type="button"
            className="btn btn-danger-quiet"
            disabled={busy}
            onClick={() => void run(onUnpublish)}
          >
            Stop publishing
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary"
          onClick={async () =>
            setMsg(
              (await copyText(url))
                ? { ok: 'Link copied.' }
                : { error: 'Couldn’t copy. Select the link and copy it.' },
            )
          }
        >
          Copy link
        </button>
      </div>
    </>
  );
}

export function PublishDialog(props: Parameters<typeof PublishPanel>[0] & { onClose: () => void }) {
  return (
    <Modal
      title={props.url ? 'Published to the web' : 'Publish to the web'}
      onClose={props.onClose}
    >
      <PublishPanel {...props} />
    </Modal>
  );
}

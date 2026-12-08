import type { NoteMeta } from '@notes/core';
import type { Heading } from '../outline';
import { Icon } from '../ui/Icon';

type Props = {
  hasNote: boolean;
  backlinks: NoteMeta[] | undefined;
  backlinksError: unknown;
  /** M10: backlinks come from the server. */
  offline?: boolean;
  headings: Heading[];
  onOpenNote: (id: string) => void;
  onHeading: (line: number) => void;
  onClose: () => void;
};

export function RightPanel(props: Props) {
  return (
    <aside className="rightpanel" aria-label="Links and outline">
      <div className="rightpanel-head only-narrow">
        <button type="button" className="icon-btn" onClick={props.onClose} aria-label="Close panel">
          <Icon name="close" />
        </button>
      </div>
      <section aria-labelledby="bl-h">
        <h2 id="bl-h">Linked from</h2>
        {!props.hasNote ? (
          <p className="panel-note">Open a note to see what links to it.</p>
        ) : props.offline && !props.backlinks ? (
          <p className="panel-note">Backlinks show up when you’re online.</p>
        ) : props.backlinksError ? (
          <p className="panel-note" role="alert">
            Couldn't load backlinks.
          </p>
        ) : !props.backlinks ? (
          <p className="panel-note">Loading…</p>
        ) : props.backlinks.length === 0 ? (
          <p className="panel-note">No other note links here yet.</p>
        ) : (
          <ul className="panel-list">
            {props.backlinks.map((n) => (
              <li key={n.id}>
                <a
                  href={`#${n.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    props.onOpenNote(n.id);
                  }}
                >
                  <span>{n.title}</span>
                  {n.path.includes('/') && (
                    <small>{n.path.slice(0, n.path.lastIndexOf('/'))}</small>
                  )}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="ol-h">
        <h2 id="ol-h">Outline</h2>
        {props.headings.length === 0 ? (
          <p className="panel-note">
            {props.hasNote ? 'Headings you write appear here.' : 'No note open.'}
          </p>
        ) : (
          <ul className="outline">
            {props.headings.map((h) => (
              <li key={`${h.line}`} style={{ '--level': h.level - 1 } as React.CSSProperties}>
                <button type="button" onClick={() => props.onHeading(h.line)}>
                  {h.text}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}

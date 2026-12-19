/**
 * M13 trail: the open columns (rounded panes) and the folded ones as 52 px spines, in trail
 * order. Spines before the open window sit left of it, the others right of it. In focus mode
 * only the active column shows.
 */
import { type Trail, type TrailLayout, trailOpen } from '@notes/core';
import type { ReactNode } from 'react';
import { useT } from '../../i18n';
import { Icon } from '../../ui/Icon';

export type ColumnInfo = { title: string; folder: string };

type Props = {
  trail: Trail;
  layout: TrailLayout;
  focus: boolean;
  info: (id: string) => ColumnInfo;
  onActivate: (index: number) => void;
  onClose: (index: number) => void;
  /** Header controls of the active column (save status, Read, Focus, the note menu). */
  activeTools: ReactNode;
  renderBody: (index: number, id: string, active: boolean) => ReactNode;
  renderFoot: (index: number, id: string) => ReactNode;
};

export function TrailColumns(props: Props) {
  const { trail } = props;
  const open = props.focus ? [trail.active] : trailOpen(trail, props.layout);
  const first = open[0] ?? 0;
  const last = open[open.length - 1] ?? 0;
  const spines = !props.focus && props.layout !== 'phone';
  return (
    <div className={`trail trail-${props.layout}${props.focus ? ' trail-focus' : ''}`}>
      {spines &&
        trail.ids
          .slice(0, first)
          .map((id, i) => (
            <Spine key={id} index={i} info={props.info(id)} onActivate={props.onActivate} />
          ))}
      {open.map((i) => {
        const id = trail.ids[i];
        if (id === undefined) return null;
        return <Column key={id} index={i} id={id} active={i === trail.active} {...props} />;
      })}
      {spines &&
        trail.ids
          .slice(last + 1)
          .map((id, k) => (
            <Spine
              key={id}
              index={last + 1 + k}
              info={props.info(id)}
              onActivate={props.onActivate}
            />
          ))}
    </div>
  );
}

export function Spine({
  index,
  info,
  onActivate,
}: {
  index: number;
  info: ColumnInfo;
  onActivate: (index: number) => void;
}) {
  const { t } = useT();
  return (
    <button
      type="button"
      className="spine"
      aria-label={t('note.column.label', { n: index + 1, title: info.title })}
      title={info.title}
      onClick={() => onActivate(index)}
    >
      <span className="spine-num">{index + 1}</span>
      <span className="spine-title">{info.title}</span>
    </button>
  );
}

function Column({
  index,
  id,
  active,
  info,
  onActivate,
  onClose,
  activeTools,
  renderBody,
  renderFoot,
}: Props & { index: number; id: string; active: boolean }) {
  const { t } = useT();
  const { title, folder } = info(id);
  const n = index + 1;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the column number button is the keyboard path
    <section
      className={active ? 'column active' : 'column'}
      aria-label={t('note.column.label', { n, title })}
      aria-current={active ? 'true' : undefined}
      onClick={
        active
          ? undefined
          : (e) => {
              // A link in a read-only column follows from it instead (see the link context).
              const el = e.target as HTMLElement;
              if (el.closest('a, button, .cm-wikilink, .cm-lp-link, .cm-lp-tag')) return;
              onActivate(index);
            }
      }
    >
      <header className="column-head">
        {active ? (
          <span className="column-num">{n}</span>
        ) : (
          <button
            type="button"
            className="column-num"
            aria-label={t('note.column.edit', { n, title })}
            title={t('note.column.editTitle')}
            onClick={() => onActivate(index)}
          >
            {n}
          </button>
        )}
        <span className="column-path" title={folder ? `${folder}/${title}` : title}>
          {folder || t('note.file.libraryRoot')}
        </span>
        <span className="column-tools">{active && activeTools}</span>
        <button
          type="button"
          className="icon-btn column-close"
          aria-label={t('note.column.close', { n })}
          title={active ? t('note.column.closeKey', { key: closeKey() }) : t('common.close')}
          onClick={() => onClose(index)}
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="column-scroll">
        {renderBody(index, id, active)}
        {renderFoot(index, id)}
      </div>
    </section>
  );
}

const closeKey = () =>
  typeof navigator !== 'undefined' && /Mac|iP(hone|ad)/.test(navigator.platform ?? '')
    ? '⌘W'
    : 'Ctrl W';

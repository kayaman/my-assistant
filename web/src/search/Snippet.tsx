import './search.css';
import { highlightSegments } from './highlight';

/** A search snippet with its matches in <mark>. Text nodes only: never innerHTML. */
export function Snippet({
  text,
  highlights,
}: {
  text: string;
  highlights: readonly (readonly [number, number])[];
}) {
  let at = 0;
  return (
    <span className="search-snippet">
      {highlightSegments(text, highlights).map((s) => {
        const key = at;
        at += s.text.length;
        return s.hit ? <mark key={key}>{s.text}</mark> : <span key={key}>{s.text}</span>;
      })}
    </span>
  );
}

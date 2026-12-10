// Full-text search (M6). Debounced 250 ms; blank queries never reach the API (the server
// answers 400 invalid_query); only the latest query's response is rendered.
import 'dart:async';

import 'package:flutter/material.dart';

import '../../workspace/error_text.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/models.dart';
import '../../offline/sync_engine.dart' show isNetworkError;
import '../../providers.dart';
import '../../workspace/skeleton.dart' show EmptyState;

const searchDebounce = Duration(milliseconds: 250);
const searchLimit = 30;

/// A run of snippet text; [hit] runs are matched terms.
typedef Segment = ({String text, bool hit});

/// Slices [text] into plain and highlighted runs from [start, end) offsets. Ranges come from
/// the server and may be unsorted, overlapping, reversed or out of bounds: they are clamped
/// and merged, never thrown on. The result holds no empty runs. Port of
/// web/src/search/highlight.ts (both sides count UTF-16 code units).
List<Segment> highlightSegments(String text, List<(int, int)> highlights) {
  if (text.isEmpty) return const [];
  final ranges = [
    for (final (a, b) in highlights)
      (a < 0 ? 0 : a, b > text.length ? text.length : b),
  ].where((r) => r.$2 > r.$1).toList()
    ..sort((x, y) => x.$1.compareTo(y.$1));
  final merged = <(int, int)>[];
  for (final r in ranges) {
    if (merged.isNotEmpty && r.$1 <= merged.last.$2) {
      final last = merged.removeLast();
      merged.add((last.$1, r.$2 > last.$2 ? r.$2 : last.$2));
    } else {
      merged.add(r);
    }
  }
  final out = <Segment>[];
  var at = 0;
  for (final (a, b) in merged) {
    if (a > at) out.add((text: text.substring(at, a), hit: false));
    out.add((text: text.substring(a, b), hit: true));
    at = b;
  }
  if (at < text.length) out.add((text: text.substring(at), hit: false));
  return out;
}

/// A search snippet with its matched terms bolded and tinted. Plain text spans only.
class SearchSnippet extends StatelessWidget {
  const SearchSnippet({super.key, required this.text, required this.highlights});
  final String text;
  final List<(int, int)> highlights;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final base = theme.textTheme.bodyMedium ?? const TextStyle();
    final mark = TextStyle(
      fontWeight: FontWeight.bold,
      backgroundColor: theme.colorScheme.primaryContainer,
      color: theme.colorScheme.onPrimaryContainer,
    );
    return RichText(
      maxLines: 3,
      overflow: TextOverflow.ellipsis,
      textScaler: MediaQuery.textScalerOf(context),
      text: TextSpan(
        style: base,
        children: [
          for (final s in highlightSegments(text, highlights))
            TextSpan(text: s.text, style: s.hit ? mark : null),
        ],
      ),
    );
  }
}

enum _Status { idle, loading, done, error }

/// Full-text search; onOpen(noteId) when a hit is chosen.
class SearchScreen extends ConsumerStatefulWidget {
  const SearchScreen({super.key, required this.vault, required this.onOpen});
  final VaultSummary vault;
  final void Function(String noteId) onOpen;

  @override
  ConsumerState<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends ConsumerState<SearchScreen> {
  final _controller = TextEditingController();
  Timer? _debounce;

  /// Bumped for every query sent (and when the query goes blank); a response is rendered
  /// only if its sequence number is still the latest.
  int _seq = 0;
  _Status _status = _Status.idle;

  /// Latest completed hits; kept while a newer query loads so the list doesn't flicker.
  List<SearchHit> _hits = const [];
  Object? _error;

  /// M10: the hits are a title search of the local copy (offline).
  bool _titlesOnly = false;

  /// Offline fallback: notes of the local tree whose title contains every word of [q].
  List<SearchHit>? _titleHits(String q) {
    final notes = ref.read(treeProvider(widget.vault.id)).value?.notes;
    if (notes == null) return null;
    final words = q.toLowerCase().split(RegExp(r'\s+')).where((w) => w.isNotEmpty).toList();
    return [
      for (final n in notes)
        if (words.every(n.title.toLowerCase().contains))
          SearchHit(note: n, snippet: '', highlights: const [], score: 0),
    ]..sort((a, b) => a.note.title.toLowerCase().compareTo(b.note.title.toLowerCase()));
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _controller.dispose();
    super.dispose();
  }

  void _onChanged(String value) {
    _debounce?.cancel();
    if (value.trim().isEmpty) {
      _seq++; // drop anything in flight
      setState(() {
        _status = _Status.idle;
        _hits = const [];
        _error = null;
      });
      return;
    }
    _debounce = Timer(searchDebounce, _run);
  }

  Future<void> _run() async {
    final q = _controller.text.trim();
    if (q.isEmpty) return;
    final seq = ++_seq;
    setState(() {
      _status = _Status.loading;
      _error = null;
    });
    void show(List<SearchHit> hits, {required bool titlesOnly}) => setState(() {
          _status = _Status.done;
          _hits = hits;
          _titlesOnly = titlesOnly;
        });
    final online = ref.read(syncStatusProvider(widget.vault.id)).value?.online ?? true;
    if (!online) {
      final local = _titleHits(q);
      if (local != null) return show(local, titlesOnly: true);
    }
    try {
      final hits = await ref.read(apiProvider).search(widget.vault.id, q, limit: searchLimit);
      if (!mounted || seq != _seq) return;
      show(hits, titlesOnly: false);
    } catch (e) {
      if (!mounted || seq != _seq) return;
      final local = isNetworkError(e) ? _titleHits(q) : null;
      if (local != null) return show(local, titlesOnly: true);
      setState(() {
        _status = _Status.error;
        _error = e;
      });
    }
  }

  /// Pops first, then reports the hit: the caller may show a dialog (unsaved changes) that
  /// must not be the route this screen pops.
  void _open(SearchHit hit) {
    final nav = Navigator.of(context);
    if (nav.canPop()) nav.pop();
    widget.onOpen(hit.note.id);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(
        title: TextField(
          key: const Key('search-field'),
          controller: _controller,
          autofocus: true,
          textInputAction: TextInputAction.search,
          decoration: InputDecoration(
            hintText: 'Search ${widget.vault.name}',
            border: InputBorder.none,
          ),
          onChanged: _onChanged,
          onSubmitted: (_) {
            _debounce?.cancel();
            _run();
          },
        ),
        actions: [
          if (_controller.text.isNotEmpty)
            IconButton(
              tooltip: 'Clear',
              icon: const Icon(Icons.clear),
              onPressed: () {
                _controller.clear();
                _onChanged('');
              },
            ),
        ],
        bottom: _status == _Status.loading
            ? const PreferredSize(
                preferredSize: Size.fromHeight(2),
                child: LinearProgressIndicator(minHeight: 2),
              )
            : null,
      ),
      body: Column(
        children: [
          Expanded(child: _body(theme)),
          Padding(
            padding: const EdgeInsets.all(8),
            child: Text(
              _titlesOnly
                  ? 'Offline: searching titles only. Full-text search needs a connection.'
                  : 'Results can lag recent edits by a few seconds.',
              style: theme.textTheme.bodySmall,
            ),
          ),
        ],
      ),
    );
  }

  Widget _body(ThemeData theme) {
    switch (_status) {
      case _Status.idle:
        return const Center(child: Text('Type to search titles, paths, tags and text.'));
      case _Status.error:
        return Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(couldnt('search', _error!), textAlign: TextAlign.center),
              const SizedBox(height: 8),
              FilledButton(onPressed: _run, child: const Text('Try again')),
            ],
          ),
        );
      case _Status.loading when _hits.isEmpty:
        return const SizedBox.shrink();
      case _Status.done when _hits.isEmpty:
        return const EmptyState(
          icon: Icons.search_off,
          title: 'No matching notes',
          message: 'Try other words, or fewer of them.',
        );
      case _Status.loading:
      case _Status.done:
        return ListView.separated(
          itemCount: _hits.length,
          separatorBuilder: (_, _) => const Divider(height: 1),
          itemBuilder: (context, i) {
            final h = _hits[i];
            return ListTile(
              key: ValueKey('hit-${h.note.id}'),
              title: Text(h.note.title),
              subtitle: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(h.note.path, style: theme.textTheme.bodySmall),
                  if (h.snippet.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: SearchSnippet(
                        key: ValueKey('snippet-${h.note.id}'),
                        text: h.snippet,
                        highlights: h.highlights,
                      ),
                    ),
                ],
              ),
              onTap: () => _open(h),
            );
          },
        );
    }
  }
}

// M13, phones: the trail as a strip of pills on top ("1 Reading list › 2 Architecture"),
// the active one filled; back and a menu button (folders drawer) at the left, search at the right.
import 'package:flutter/foundation.dart' show listEquals;
import 'package:flutter/material.dart';

import '../../theme/app_theme.dart';

class TrailStrip extends StatefulWidget {
  const TrailStrip({
    super.key,
    required this.titles,
    required this.active,
    required this.onSelect,
    required this.onMenu,
    required this.onSearch,
    this.onBack,
    this.trailing = const [],
  });

  /// Back: the previous column, then from the first to the folders (like the system back).
  final VoidCallback? onBack;

  /// One title per column, in trail order.
  final List<String> titles;
  final int active;
  final void Function(int index) onSelect;
  final VoidCallback onMenu;
  final VoidCallback onSearch;

  /// After the search button (the account menu).
  final List<Widget> trailing;

  @override
  State<TrailStrip> createState() => _TrailStripState();
}

class _TrailStripState extends State<TrailStrip> {
  final _scroll = ScrollController();
  List<GlobalKey> _keys = [];

  @override
  void initState() {
    super.initState();
    _keepActiveInView();
  }

  @override
  void didUpdateWidget(TrailStrip old) {
    super.didUpdateWidget(old);
    // Titles change too (the tree loads after the strip): pill widths move the active one.
    if (old.active != widget.active || !listEquals(old.titles, widget.titles)) _keepActiveInView();
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  void _keepActiveInView() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || widget.active < 0 || widget.active >= _keys.length) return;
      final ctx = _keys[widget.active].currentContext;
      if (ctx == null) return;
      Scrollable.ensureVisible(
        ctx,
        alignment: 0.5,
        duration: NotesTokens.motion(context, NotesTokens.motionOpen),
        curve: Curves.easeOutCubic,
      );
    });
  }

  @override
  Widget build(BuildContext context) {
    final t = NotesTokens.of(context);
    if (_keys.length != widget.titles.length) {
      _keys = [for (var i = 0; i < widget.titles.length; i++) GlobalKey()];
    }
    return Material(
      key: const Key('trail-strip'),
      color: t.pane,
      shape: Border(bottom: BorderSide(color: t.rule)),
      child: SizedBox(
        height: NotesTokens.stripHeight,
        child: Row(
          children: [
            if (widget.onBack != null)
              IconButton(
                key: const Key('trail-back'),
                tooltip: 'Back',
                icon: const Icon(Icons.arrow_back),
                onPressed: widget.onBack,
              ),
            IconButton(tooltip: 'Open navigation menu', icon: const Icon(Icons.menu), onPressed: widget.onMenu),
            Expanded(
              // At most 12 pills: built all at once, so the active one can always be scrolled to.
              child: SingleChildScrollView(
                controller: _scroll,
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(vertical: 10),
                child: Row(
                  children: [
                    for (var i = 0; i < widget.titles.length; i++) ...[
                      if (i > 0)
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 2),
                          child: ExcludeSemantics(child: Icon(Icons.chevron_right, size: 16, color: t.muted)),
                        ),
                      _pill(context, i, t),
                    ],
                  ],
                ),
              ),
            ),
            IconButton(tooltip: 'Search', icon: const Icon(Icons.search), onPressed: widget.onSearch),
            ...widget.trailing,
          ],
        ),
      ),
    );
  }

  Widget _pill(BuildContext context, int i, NotesTokens t) {
    final on = i == widget.active;
    final fg = on ? Theme.of(context).colorScheme.onPrimary : t.ink2;
    return Semantics(
      key: _keys[i],
      button: true,
      selected: on,
      label: 'Column ${i + 1}: ${widget.titles[i]}',
      excludeSemantics: true,
      child: Material(
        color: on ? t.ink : t.pane,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(NotesTokens.radiusControl),
          side: BorderSide(color: on ? t.ink : t.rule),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          key: ValueKey('pill:$i'),
          onTap: () => widget.onSelect(i),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 200),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text('${i + 1}', style: head(null, size: 13).copyWith(color: fg)),
                  const SizedBox(width: 6),
                  Flexible(
                    child: Text(
                      widget.titles[i],
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: sans(null, size: 13, weight: on ? 600 : 500).copyWith(color: fg),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

// M13, phones: the trail as a strip of pills on top ("1 Reading list › 2 Architecture"),
// the active one filled; a menu button (folders drawer) at the left, search at the right.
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
    this.trailing = const [],
  });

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
    if (old.active != widget.active || old.titles.length != widget.titles.length) _keepActiveInView();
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
            IconButton(tooltip: 'Open navigation menu', icon: const Icon(Icons.menu), onPressed: widget.onMenu),
            Expanded(
              child: ListView.separated(
                controller: _scroll,
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(vertical: 10),
                itemCount: widget.titles.length,
                separatorBuilder: (_, _) => Center(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 2),
                    child: ExcludeSemantics(child: Icon(Icons.chevron_right, size: 16, color: t.muted)),
                  ),
                ),
                itemBuilder: (context, i) => _pill(context, i, t),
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
        color: on ? t.accent : t.pane2,
        shape: StadiumBorder(side: BorderSide(color: on ? t.accent : t.rule)),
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
                  Text('${i + 1}', style: display(null, size: 13, weight: 700).copyWith(color: fg)),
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

// Settings: appearance (this device) and, for the vault's owner, the vault's daily note and
// template settings (PATCH /api/vaults/{id}).
import 'package:flutter/material.dart';

import '../workspace/error_text.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api.dart';
import '../api/models.dart';
import '../core/notetext.dart';
import '../core/paths.dart';
import '../providers.dart';
import '../theme/app_theme.dart';
import 'app_settings.dart';

Future<void> openSettings(BuildContext context, {VaultSummary? vault}) => Navigator.of(context)
    .push(MaterialPageRoute<void>(builder: (_) => SettingsScreen(vault: vault)));

class SettingsScreen extends ConsumerWidget {
  const SettingsScreen({super.key, this.vault});

  /// The open vault, if any; its settings section is shown to the owner only.
  final VaultSummary? vault;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(settingsProvider);
    final ctl = ref.read(settingsProvider.notifier);
    final theme = Theme.of(context);
    final v = vault;
    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 640),
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Text('Appearance', style: theme.textTheme.titleMedium),
              const SizedBox(height: 12),
              const Text('Theme'),
              const SizedBox(height: 8),
              SegmentedButton<ThemeMode>(
                segments: const [
                  ButtonSegment(value: ThemeMode.system, label: Text('System'), icon: Icon(Icons.brightness_auto)),
                  ButtonSegment(value: ThemeMode.light, label: Text('Light'), icon: Icon(Icons.light_mode)),
                  ButtonSegment(value: ThemeMode.dark, label: Text('Dark'), icon: Icon(Icons.dark_mode)),
                ],
                selected: {s.themeMode},
                onSelectionChanged: (m) => ctl.setThemeMode(m.single),
              ),
              const SizedBox(height: 16),
              const Text('Highlighter'),
              const SizedBox(height: 8),
              Wrap(
                spacing: 12,
                runSpacing: 8,
                children: [
                  for (final p in pens) _PenSwatch(pen: p, selected: s.pen == p.name, onTap: () => ctl.setPen(p.name)),
                ],
              ),
              const SizedBox(height: 16),
              const Text('Text size'),
              const SizedBox(height: 8),
              SegmentedButton<TextSize>(
                segments: [
                  for (final t in TextSize.values) ButtonSegment(value: t, label: Text(t.label)),
                ],
                selected: {s.textSize},
                onSelectionChanged: (t) => ctl.setTextSize(t.single),
              ),
              if (v != null && v.role == Role.owner) ...[
                const SizedBox(height: 32),
                const Divider(),
                const SizedBox(height: 8),
                Text('Library settings', style: theme.textTheme.titleMedium),
                Text('For everyone in “${v.name}”.', style: theme.textTheme.bodySmall),
                const SizedBox(height: 12),
                VaultSettingsForm(vault: v),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// One highlighter pen: its fill, square; the chosen one ringed in the ink, with a tick in the
/// ink that sits on the highlighter.
class _PenSwatch extends StatelessWidget {
  const _PenSwatch({required this.pen, required this.selected, required this.onTap});
  final Pen pen;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = NotesTokens.of(context);
    return Tooltip(
      message: pen.name,
      child: InkResponse(
        key: Key('pen-${pen.name}'),
        onTap: onTap,
        radius: 24,
        child: Semantics(
          label: '${pen.name} highlighter',
          selected: selected,
          button: true,
          child: Container(
            width: 40,
            height: 40,
            padding: const EdgeInsets.all(2),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(NotesTokens.radiusControl + 2),
              border: Border.all(color: selected ? t.ink : Colors.transparent, width: 2),
            ),
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: pen.color,
                borderRadius: BorderRadius.circular(NotesTokens.radiusControl),
                border: Border.all(color: t.rule),
              ),
              child: selected ? Icon(Icons.check, color: t.hlInk, size: 20) : null,
            ),
          ),
        ),
      ),
    );
  }
}

/// Daily folder, format (with a preview), daily template and templates folder (owner).
class VaultSettingsForm extends ConsumerStatefulWidget {
  const VaultSettingsForm({super.key, required this.vault});
  final VaultSummary vault;

  @override
  ConsumerState<VaultSettingsForm> createState() => _VaultSettingsFormState();
}

class _VaultSettingsFormState extends ConsumerState<VaultSettingsForm> {
  late final VaultSettings _initial = ref.read(vaultSettingsOverrideProvider(widget.vault.id)) ?? widget.vault.settings;
  late final _folder = TextEditingController(text: _initial.dailyFolder);
  late final _format = TextEditingController(text: _initial.dailyFormat);
  late final _template = TextEditingController(
    text: _initial.dailyTemplate?.replaceFirst(RegExp(r'\.md$', caseSensitive: false), '') ?? '',
  );
  late final _templates = TextEditingController(text: _initial.templatesFolder);
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    for (final c in [_folder, _format, _template, _templates]) {
      c.addListener(() => setState(() {}));
    }
  }

  @override
  void dispose() {
    for (final c in [_folder, _format, _template, _templates]) {
      c.dispose();
    }
    super.dispose();
  }

  /// '' (vault root) or a normalized folder path; throws on bad input.
  static String _folderOf(String raw) => raw.trim().replaceAll(RegExp(r'^/+|/+$'), '').isEmpty ? '' : normalizePath(raw);

  /// The settings in the form, or an error message.
  (VaultSettings?, String?) _parse() {
    final format = _format.text.trim();
    if (format.isEmpty) return (null, 'Enter a date format.');
    String folder, templates;
    try {
      folder = _folderOf(_folder.text);
    } on InvalidPathException {
      return (null, 'The daily notes folder isn’t a valid folder name.');
    }
    try {
      templates = _folderOf(_templates.text);
    } on InvalidPathException {
      return (null, 'The templates folder isn’t a valid folder name.');
    }
    String? template;
    final t = _template.text.trim();
    if (t.isNotEmpty) {
      try {
        template = normalizePath('${normalizePath(t).replaceFirst(RegExp(r'\.md$', caseSensitive: false), '')}.md');
      } on InvalidPathException {
        return (null, 'The daily template isn’t a valid note path.');
      }
    }
    final s = VaultSettings(dailyFolder: folder, dailyFormat: format, dailyTemplate: template, templatesFolder: templates);
    try {
      normalizePath(dailyNotePath(s, DateTime.now()));
    } on InvalidPathException {
      return (null, 'That date format doesn’t make a valid file name.');
    }
    return (s, null);
  }

  Future<void> _save() async {
    final (s, err) = _parse();
    if (s == null) return setState(() => _error = err);
    setState(() {
      _busy = true;
      _error = null;
    });
    final messenger = ScaffoldMessenger.of(context);
    try {
      final v = await ref.read(apiProvider).updateVaultSettings(widget.vault.id, s);
      ref.read(vaultSettingsOverrideProvider(widget.vault.id).notifier).set(v.settings);
      messenger.showSnackBar(const SnackBar(content: Text('Library settings saved.')));
    } on UnauthorizedException {
      return;
    } catch (e) {
      if (mounted) setState(() => _error = couldnt('save', e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final online = ref.isOnline(widget.vault.id);
    final (parsed, _) = _parse();
    final preview = parsed == null ? null : dailyNotePath(parsed, DateTime.now());
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          key: const Key('daily-folder'),
          controller: _folder,
          decoration: const InputDecoration(labelText: 'Daily notes folder', helperText: 'Empty = the library root.'),
        ),
        const SizedBox(height: 12),
        TextField(
          key: const Key('daily-format'),
          controller: _format,
          decoration: InputDecoration(
            labelText: 'Daily note name format',
            helperText: preview == null ? 'Tokens: YYYY MM DD ddd dddd MMM MMMM, [literal]' : 'Today: $preview',
          ),
        ),
        const SizedBox(height: 12),
        TextField(
          key: const Key('daily-template'),
          controller: _template,
          decoration: const InputDecoration(
            labelText: 'Daily note template (optional)',
            helperText: 'A note path, like Templates/Daily.',
          ),
        ),
        const SizedBox(height: 12),
        TextField(
          key: const Key('templates-folder'),
          controller: _templates,
          decoration: const InputDecoration(labelText: 'Templates folder'),
        ),
        if (_error != null) ...[
          const SizedBox(height: 12),
          Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
        ],
        const SizedBox(height: 16),
        Row(
          mainAxisAlignment: MainAxisAlignment.end,
          children: [
            if (!online)
              Flexible(
                child: Padding(
                  padding: const EdgeInsets.only(right: 12),
                  child: Text('Offline: $onlineOnlyHint', style: Theme.of(context).textTheme.bodySmall),
                ),
              ),
            FilledButton(
              onPressed: _busy || !online ? null : _save,
              child: const Text('Save library settings'),
            ),
          ],
        ),
      ],
    );
  }
}

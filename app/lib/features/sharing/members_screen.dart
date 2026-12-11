// Vault sharing (M7). The owner invites, changes roles and removes; everyone else sees the
// list and can leave. The server orders the list (owner, active by name, invites).
import 'package:flutter/material.dart';

import '../../workspace/error_text.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/api.dart';
import '../../api/models.dart';
import '../../providers.dart';

/// A vault's members in server order; invalidate after any change.
final membersProvider = FutureProvider.autoDispose.family<List<Member>, String>(
  (ref, vaultId) => ref.watch(apiProvider).members(vaultId),
);

final _emailRe = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');

/// Basic shape check; the server normalizes and has the final word (400 invalid_email).
bool looksLikeEmail(String s) => _emailRe.hasMatch(s.trim());

/// Friendly copy for errors from the members endpoints (port of web sharingError).
String sharingError(Object e) {
  if (e is ApiException) {
    switch (e.code) {
      case 'already_member':
        return 'That person already has access to this library or has a pending invite.';
      case 'owner_immutable':
        return 'The library owner’s access can’t be changed or removed.';
      case 'invalid_email':
        return 'That doesn’t look like an email address.';
      case 'member_not_found':
        return 'That person no longer has access. The list has been refreshed.';
      case 'busy':
        return 'The library is busy right now. Please try again.';
    }
    if (e.status == 403) return 'Only the library owner can manage who has access.';
    return friendlyError(e);
  }
  return friendlyError(e);
}

const _roleLabel = {Role.owner: 'Owner', Role.editor: 'Editor', Role.viewer: 'Viewer'};

/// Members list; owner can invite, change role, remove; others can leave.
class MembersScreen extends ConsumerWidget {
  const MembersScreen({super.key, required this.vault});
  final VaultSummary vault;

  bool get _isOwner => vault.role == Role.owner;

  void _snack(BuildContext context, String text) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(text)));
  }

  Future<bool> _confirm(BuildContext context, String title, String message, String action) async =>
      await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(title),
          content: Text(message),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
            FilledButton(onPressed: () => Navigator.pop(context, true), child: Text(action)),
          ],
        ),
      ) ==
      true;

  Future<void> _invite(BuildContext context, WidgetRef ref) async {
    final api = ref.read(apiProvider);
    final m = await showDialog<Member>(
      context: context,
      builder: (_) => _InviteDialog(invite: (email, role) => api.invite(vault.id, email, role)),
    );
    if (m == null || !context.mounted) return;
    ref.invalidate(membersProvider(vault.id));
    _snack(
      context,
      m.status == 'invited'
          ? 'Invited ${m.email}. They’ll get access the first time they sign in.'
          : '${m.name ?? m.email} can now open this library.',
    );
  }

  Future<void> _changeRole(BuildContext context, WidgetRef ref, Member m, Role role) async {
    if (role == m.role) return;
    try {
      await ref.read(apiProvider).changeRole(vault.id, m.memberKey, role);
    } catch (e) {
      if (context.mounted) _snack(context, sharingError(e));
    }
    // The list only matters while this screen shows it; ref is unusable once it's gone.
    if (context.mounted) ref.invalidate(membersProvider(vault.id));
  }

  Future<void> _remove(BuildContext context, WidgetRef ref, Member m) async {
    final invited = m.status == 'invited';
    final ok = await _confirm(
      context,
      invited ? 'Cancel invite?' : 'Remove access?',
      invited
          ? '${m.email} won’t get access to “${vault.name}” when they sign in.'
          : '${m.name ?? m.email} will lose access to “${vault.name}”.',
      invited ? 'Cancel invite' : 'Remove',
    );
    if (!ok || !context.mounted) return;
    try {
      await ref.read(apiProvider).removeMember(vault.id, m.memberKey);
    } catch (e) {
      if (context.mounted) _snack(context, sharingError(e));
    }
    if (context.mounted) ref.invalidate(membersProvider(vault.id));
  }

  Future<void> _leave(BuildContext context, WidgetRef ref, String myId) async {
    final ok = await _confirm(
      context,
      'Leave library?',
      'You’ll lose access to “${vault.name}”. To come back, the owner has to invite you again.',
      'Leave library',
    );
    if (!ok || !context.mounted) return;
    // Who can open which vault changes even if this screen is gone by the time it's done.
    final container = ProviderScope.containerOf(context, listen: false);
    try {
      await container.read(apiProvider).removeMember(vault.id, myId);
    } catch (e) {
      if (context.mounted) _snack(context, sharingError(e));
      return;
    }
    container.invalidate(meProvider);
    if (context.mounted) Navigator.of(context).popUntil((r) => r.isFirst);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final members = ref.watch(membersProvider(vault.id));
    final myId = ref.watch(meProvider).value?.userId;
    return Scaffold(
      appBar: AppBar(title: Text('Share “${vault.name}”')),
      floatingActionButton: _isOwner
          ? FloatingActionButton.extended(
              onPressed: () => _invite(context, ref),
              icon: const Icon(Icons.person_add_alt),
              label: const Text('Invite'),
            )
          : null,
      body: members.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text('Couldn’t load the members. ${sharingError(e)}', textAlign: TextAlign.center),
              const SizedBox(height: 8),
              FilledButton(
                onPressed: () => ref.invalidate(membersProvider(vault.id)),
                child: const Text('Try again'),
              ),
            ],
          ),
        ),
        data: (list) => ListView(
          padding: const EdgeInsets.only(bottom: 88),
          children: [
            if (!_isOwner)
              Padding(
                padding: const EdgeInsets.all(16),
                child: Text(
                  'You’re ${vault.role == Role.editor ? 'an editor' : 'a viewer'} here. '
                  'Only the owner can invite people or change access.',
                ),
              ),
            for (final m in list) _row(context, ref, m, myId),
            if (!_isOwner && myId != null)
              Padding(
                padding: const EdgeInsets.all(16),
                child: OutlinedButton.icon(
                  style: OutlinedButton.styleFrom(foregroundColor: Theme.of(context).colorScheme.error),
                  onPressed: () => _leave(context, ref, myId),
                  icon: const Icon(Icons.logout),
                  label: const Text('Leave library'),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _row(BuildContext context, WidgetRef ref, Member m, String? myId) {
    final invited = m.status == 'invited';
    final label = invited ? m.email : (m.name ?? m.email);
    final you = myId != null && m.userId == myId;
    // The owner row is never editable (owner_immutable).
    final editable = _isOwner && m.role != Role.owner;
    return ListTile(
      key: ValueKey('member-${m.memberKey}'),
      leading: CircleAvatar(child: Text(_initials(m))),
      title: Row(
        children: [
          Flexible(child: Text(you ? '$label (you)' : label, overflow: TextOverflow.ellipsis)),
          if (invited) ...[
            const SizedBox(width: 8),
            const Chip(label: Text('Invited'), visualDensity: VisualDensity.compact),
          ],
        ],
      ),
      subtitle: invited
          ? const Text('Hasn’t signed in yet')
          : (m.name != null ? Text(m.email) : null),
      trailing: editable
          ? Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                DropdownButton<Role>(
                  key: ValueKey('role-${m.memberKey}'),
                  value: m.role,
                  underline: const SizedBox.shrink(),
                  items: const [
                    DropdownMenuItem(value: Role.editor, child: Text('Editor')),
                    DropdownMenuItem(value: Role.viewer, child: Text('Viewer')),
                  ],
                  onChanged: (r) {
                    if (r != null) _changeRole(context, ref, m, r);
                  },
                ),
                IconButton(
                  tooltip: 'Remove $label',
                  icon: const Icon(Icons.person_remove_outlined),
                  onPressed: () => _remove(context, ref, m),
                ),
              ],
            )
          : Text(_roleLabel[m.role]!),
    );
  }
}

String _initials(Member m) {
  final words = (m.name ?? '').trim().split(RegExp(r'\s+')).where((w) => w.isNotEmpty).toList();
  if (words.isNotEmpty) {
    return '${words.first[0]}${words.length > 1 ? words.last[0] : ''}'.toUpperCase();
  }
  final e = m.email.trim();
  return e.isEmpty ? '?' : e[0].toUpperCase();
}

class _InviteDialog extends StatefulWidget {
  const _InviteDialog({required this.invite});
  final Future<Member> Function(String email, Role role) invite;

  @override
  State<_InviteDialog> createState() => _InviteDialogState();
}

class _InviteDialogState extends State<_InviteDialog> {
  final _email = TextEditingController();
  Role _role = Role.editor;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _email.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return;
    final email = _email.text.trim();
    if (email.isEmpty) return setState(() => _error = 'Enter an email address first.');
    if (!looksLikeEmail(email)) return setState(() => _error = 'That doesn’t look like an email address.');
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final m = await widget.invite(email, _role);
      if (mounted) Navigator.of(context).pop(m);
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = sharingError(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Invite by email'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextField(
            key: const Key('invite-email'),
            controller: _email,
            autofocus: true,
            keyboardType: TextInputType.emailAddress,
            autocorrect: false,
            decoration: InputDecoration(
              labelText: 'Email',
              hintText: 'name@example.com',
              errorText: _error,
              errorMaxLines: 3,
            ),
            onChanged: (_) {
              if (_error != null) setState(() => _error = null);
            },
            onSubmitted: (_) => _submit(),
          ),
          const SizedBox(height: 12),
          DropdownButtonFormField<Role>(
            key: const Key('invite-role'),
            initialValue: _role,
            decoration: const InputDecoration(labelText: 'Role'),
            items: const [
              DropdownMenuItem(value: Role.editor, child: Text('Editor')),
              DropdownMenuItem(value: Role.viewer, child: Text('Viewer')),
            ],
            onChanged: (r) => setState(() => _role = r ?? _role),
          ),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(onPressed: _busy ? null : _submit, child: const Text('Send invite')),
      ],
    );
  }
}

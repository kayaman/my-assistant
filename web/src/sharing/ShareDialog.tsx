import type { Me, Member, MembersRes, VaultSummary } from '@notes/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { api } from '../api';
import { Icon } from '../ui/Icon';
import { ConfirmDialog, Modal } from '../ui/Modal';
import { initials, membersKey, ROLE_LABEL, sharingError } from './model';
import './sharing.css';

type GrantRole = 'editor' | 'viewer';
type Props = {
  vault: VaultSummary;
  me: Me['user'];
  onClose: () => void;
  /** Called after the current user left the vault. */
  onLeft: () => Promise<void> | void;
};

/** Who can open this vault. The owner manages it; everyone else sees it and can leave. */
export function ShareDialog({ vault, me, onClose, onLeft }: Props) {
  const qc = useQueryClient();
  const isOwner = vault.role === 'owner';
  const q = useQuery({ queryKey: membersKey(vault.id), queryFn: () => api.members(vault.id) });
  const members = q.data?.members;
  const [rowError, setRowError] = useState<{ key: string; text: string }>();
  const [confirm, setConfirm] = useState<
    { kind: 'remove'; member: Member } | { kind: 'leave' } | null
  >(null);
  const refresh = () => qc.invalidateQueries({ queryKey: membersKey(vault.id) });

  async function changeRole(m: Member, role: GrantRole) {
    setRowError(undefined);
    // Optimistic: the select shows the new role at once; the refetch below settles it.
    qc.setQueryData<MembersRes>(membersKey(vault.id), (d) =>
      d ? { members: d.members.map((x) => (x.memberKey === m.memberKey ? { ...x, role } : x)) } : d,
    );
    try {
      await api.changeRole(vault.id, m.memberKey, { role });
    } catch (e) {
      setRowError({ key: m.memberKey, text: sharingError(e) });
    }
    await refresh();
  }

  return (
    <>
      <Modal title={`Share “${vault.name}”`} onClose={onClose} className="share-dialog">
        {isOwner ? (
          <InviteForm vaultId={vault.id} onInvited={refresh} />
        ) : (
          <p className="share-note">
            You’re {vault.role === 'editor' ? 'an editor' : 'a viewer'} here. Only the owner can
            invite people or change access.
          </p>
        )}

        <h3 className="share-subhead">People with access</h3>
        {q.error ? (
          <p className="field-error" role="alert">
            Couldn’t load the members. {sharingError(q.error)}
          </p>
        ) : !members ? (
          <p className="share-note" aria-busy="true">
            Loading…
          </p>
        ) : (
          <ul className="member-list" aria-label="Members">
            {members.map((m) => {
              const you = m.userId === me.id;
              const editable = isOwner && m.role !== 'owner';
              const label = m.status === 'active' ? (m.name ?? m.email) : m.email;
              return (
                <li key={m.memberKey} className="member-row">
                  <span
                    className={`avatar${m.status === 'invited' ? ' avatar-invited' : ''}`}
                    aria-hidden="true"
                  >
                    {initials(m)}
                  </span>
                  <span className="member-who">
                    <span className="member-name">
                      {label}
                      {you && <span className="member-you"> (you)</span>}
                    </span>
                    {m.status === 'active' && m.name && (
                      <span className="member-email">{m.email}</span>
                    )}
                    {m.status === 'invited' && (
                      <span className="member-email">Hasn’t signed in yet</span>
                    )}
                  </span>
                  {m.status === 'invited' && <span className="status-pill">Invited</span>}
                  {editable ? (
                    <>
                      <select
                        className="role-select"
                        aria-label={`Role for ${label}`}
                        value={m.role}
                        onChange={(e) => void changeRole(m, e.target.value as GrantRole)}
                      >
                        <option value="editor">Editor</option>
                        <option value="viewer">Viewer</option>
                      </select>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Remove ${label}`}
                        title="Remove"
                        onClick={() => setConfirm({ kind: 'remove', member: m })}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    </>
                  ) : (
                    <span className={`role-badge role-${m.role}`}>{ROLE_LABEL[m.role]}</span>
                  )}
                  {rowError?.key === m.memberKey && (
                    <p className="field-error member-error" role="alert">
                      {rowError.text}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {!isOwner && (
          <div className="modal-actions share-leave">
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => setConfirm({ kind: 'leave' })}
            >
              Leave library
            </button>
          </div>
        )}
      </Modal>

      {confirm?.kind === 'remove' && (
        <ConfirmDialog
          title={confirm.member.status === 'invited' ? 'Cancel invite?' : 'Remove access?'}
          message={
            <p>
              {confirm.member.status === 'invited'
                ? `${confirm.member.email} won’t get access to “${vault.name}” when they sign in.`
                : `${confirm.member.name ?? confirm.member.email} will lose access to “${vault.name}”.`}
            </p>
          }
          confirmLabel={confirm.member.status === 'invited' ? 'Cancel invite' : 'Remove'}
          danger
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            try {
              await api.removeMember(vault.id, confirm.member.memberKey);
            } catch (e) {
              await refresh();
              throw new Error(sharingError(e));
            }
            await refresh();
            setConfirm(null);
          }}
        />
      )}
      {confirm?.kind === 'leave' && (
        <ConfirmDialog
          title="Leave library?"
          message={
            <p>
              You’ll lose access to “{vault.name}”. To come back, the owner has to invite you again.
            </p>
          }
          confirmLabel="Leave library"
          danger
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            try {
              await api.removeMember(vault.id, me.id);
            } catch (e) {
              throw new Error(sharingError(e));
            }
            setConfirm(null);
            await onLeft();
          }}
        />
      )}
    </>
  );
}

function InviteForm({ vaultId, onInvited }: { vaultId: string; onInvited: () => unknown }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<GrantRole>('editor');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<Member>();
  const emailId = useId();
  const roleId = useId();
  const errId = useId();

  return (
    <form
      className="invite-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        if (!email.trim()) {
          setError('Enter an email address first.');
          return;
        }
        setBusy(true);
        setError(undefined);
        setDone(undefined);
        try {
          const m = await api.invite(vaultId, { email: email.trim(), role });
          setDone(m);
          setEmail('');
          await onInvited();
        } catch (err) {
          setError(sharingError(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="invite-row">
        <label className="field invite-email" htmlFor={emailId}>
          <span>Invite by email</span>
          <input
            id={emailId}
            type="email"
            value={email}
            placeholder="name@example.com"
            autoComplete="off"
            aria-invalid={!!error}
            aria-describedby={error ? errId : undefined}
            onChange={(e) => {
              setEmail(e.target.value);
              setError(undefined);
            }}
            // biome-ignore lint/a11y/noAutofocus: inviting is the dialog's main task for the owner
            autoFocus
          />
        </label>
        <label className="field invite-role" htmlFor={roleId}>
          <span>Role</span>
          <select
            id={roleId}
            className="role-select"
            value={role}
            onChange={(e) => setRole(e.target.value as GrantRole)}
          >
            <option value="editor">Editor</option>
            <option value="viewer">Viewer</option>
          </select>
        </label>
        <button type="submit" className="btn btn-primary invite-submit" disabled={busy}>
          Invite
        </button>
      </div>
      {error && (
        <p className="field-error" id={errId} role="alert">
          {error}
        </p>
      )}
      {done && (
        <p className="field-hint invite-done" role="status">
          {done.status === 'invited'
            ? `They’ll get access the first time they sign in with Google using ${done.email}.`
            : `${done.name ?? done.email} can now open this library as ${done.role === 'editor' ? 'an editor' : 'a viewer'}.`}
        </p>
      )}
    </form>
  );
}

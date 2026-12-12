import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ROLE_LABELS, type ModuleState, type UserSummary } from '@sms/shared';
import { Card, Chip, PageHeader, Stat } from '@sms/ui';
import { api } from '../api';
import { useAuth } from '../auth';

/** Prototype screen 1. Shows only what the foundation holds so far: schools, people and module entitlements. */
export function Dashboard() {
  const { me, can } = useAuth();
  const school = me!.schools[0];
  const modules = useQuery({ queryKey: ['modules', school?.id], queryFn: () => api<ModuleState[]>(`/schools/${school!.id}/modules`), enabled: !!school });
  const people = useQuery({ queryKey: ['users'], queryFn: () => api<UserSummary[]>('/users'), enabled: can('user.read') });

  const active = (modules.data ?? []).filter((m) => m.active);
  const addonsOn = active.filter((m) => m.tier === 'addon').length;

  return (
    <>
      <PageHeader
        title="Dashboard"
        subtitle={`${me!.tenant.name} · signed in as ${me!.user.fullName}`}
        actions={can('user.invite') ? <Link className="btn btn-primary" to="/people">Add staff or guardians</Link> : undefined}
      />
      <div className="grid-stats">
        <Stat label={me!.tenant.kind === 'group' ? 'Schools in this group' : 'School'} value={me!.schools.length} note={me!.schools.map((s) => s.name).join(', ')} />
        {can('user.read') && <Stat label="People with access" value={people.data?.length ?? '—'} note={<Link to="/people">View people</Link>} />}
        <Stat label="Modules switched on" value={modules.data ? active.length : '—'} note={`${addonsOn} add-on${addonsOn === 1 ? '' : 's'} on`} />
      </div>
      <div className="row" style={{ alignItems: 'flex-start', gap: 24 }}>
        <div style={{ flex: '3 1 420px', minWidth: 0 }}>
          <Card title="Your modules" actions={<Link to="/modules">Manage modules</Link>}>
            <div className="row" style={{ gap: 8 }}>
              {(modules.data ?? []).map((m) => (
                <Chip key={m.key} tone={m.active ? 'ok' : 'neutral'}>
                  {m.name}
                  {m.active ? '' : ' · off'}
                </Chip>
              ))}
              {modules.isLoading && <span className="muted">Loading…</span>}
            </div>
          </Card>
        </div>
        <div style={{ flex: '2 1 300px', minWidth: 0 }}>
          <Card title="Your access">
            <ul style={{ margin: 0, padding: 0, listStyle: 'none' }} className="stack">
              {me!.roles.map((r) => (
                <li key={`${r.role}:${r.schoolId}`}>
                  <strong>{ROLE_LABELS[r.role]}</strong>
                  <div className="muted">{r.schoolId ? (me!.schools.find((s) => s.id === r.schoolId)?.name ?? 'One school') : 'Every school in the group'}</div>
                </li>
              ))}
              {!me!.user.totpEnabled && me!.user.email && (
                <li>
                  <Link to="/account">Switch on the second sign-in step</Link>
                </li>
              )}
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}

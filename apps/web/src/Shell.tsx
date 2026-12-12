import { useQuery } from '@tanstack/react-query';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { ROLE_LABELS, type ModuleState } from '@sms/shared';
import { Button } from '@sms/ui';
import { api } from './api';
import { useAuth } from './auth';

/** The shell pattern from the prototype: side navigation, top bar with school and user, content area. */
export function Shell() {
  const { me, signOut, can } = useAuth();
  const navigate = useNavigate();
  const school = me!.schools[0];
  const modules = useQuery({
    queryKey: ['modules', school?.id],
    queryFn: () => api<ModuleState[]>(`/schools/${school!.id}/modules`),
    enabled: !!school,
  });
  const addons = (modules.data ?? []).filter((m) => m.tier === 'addon');
  const roleNames = [...new Set(me!.roles.map((r) => ROLE_LABELS[r.role]))].join(', ');

  return (
    <div className="shell">
      <nav className="shell-nav" aria-label="Main">
        <div className="shell-brand">School Manager</div>
        <div className="shell-links">
          <NavLink to="/" end>Dashboard</NavLink>
          {can('user.read') && <NavLink to="/people">People</NavLink>}
          <NavLink to="/modules">Modules</NavLink>
          <NavLink to="/account">Account security</NavLink>
        </div>
        {addons.length > 0 && (
          <div className="shell-links">
            <div className="shell-section">Add-on modules</div>
            {addons.map((m) => (
              <div key={m.key} className="off">
                {m.name}
                <span style={{ fontSize: 12 }}>{m.active ? 'On' : 'Not subscribed'}</span>
              </div>
            ))}
          </div>
        )}
      </nav>
      <div className="shell-main">
        <header className="shell-top">
          <strong style={{ flex: '1 1 200px' }}>
            {me!.tenant.name}
            {me!.schools.length > 1 && <span className="muted" style={{ fontWeight: 400 }}> · {me!.schools.length} schools</span>}
          </strong>
          <span className="muted">
            {me!.user.fullName} · {roleNames}
          </span>
          <Button
            variant="quiet"
            onClick={async () => {
              await signOut();
              navigate('/sign-in');
            }}
          >
            Sign out
          </Button>
        </header>
        <main className="shell-content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

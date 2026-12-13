import { useEffect } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { ROLE_LABELS } from '@sms/shared';
import { Button, Chip } from '@sms/ui';
import { useAuth } from './auth';
import { flush, useOnline, usePending } from './offline';
import { useSchool } from './school';

/** The shell pattern from the prototype: side navigation, top bar with school, sync status and user, content area. */
export function Shell() {
  const { me, signOut, can } = useAuth();
  const { school, setSchoolId } = useSchool();
  const navigate = useNavigate();
  const online = useOnline();
  const pending = usePending();
  const roleNames = [...new Set(me!.roles.map((r) => ROLE_LABELS[r.role]))].join(', ');
  const staff = can('student.read', school.id);
  const has = (key: string) => (school.modules ?? []).includes(key);

  useEffect(() => {
    if (online) void flush();
  }, [online]);

  return (
    <div className="shell">
      <nav className="shell-nav" aria-label="Main">
        <div className="shell-brand">School Manager</div>
        <div className="shell-links">
          <NavLink to="/" end>Dashboard</NavLink>
          {staff && <NavLink to="/students">Students</NavLink>}
          {can('attendance.read', school.id) && <NavLink to="/attendance">Attendance</NavLink>}
          {staff && <NavLink to="/timetable">Timetable</NavLink>}
          {staff && <NavLink to="/exams">Examinations</NavLink>}
          {can('fee.read', school.id) && <NavLink to="/finance">Finance</NavLink>}
          {can('payroll.read', school.id) && <NavLink to="/payroll">Payroll</NavLink>}
          {has('assignments') && can('assignment.manage', school.id) && <NavLink to="/assignments">Assignments</NavLink>}
          {has('library') && can('library.manage', school.id) && <NavLink to="/library">Library</NavLink>}
          {has('transport') && can('transport.manage', school.id) && <NavLink to="/transport">Transport</NavLink>}
          {has('hostel') && can('hostel.manage', school.id) && <NavLink to="/hostel">Hostel</NavLink>}
          {can('staff.read', school.id) && <NavLink to="/staff">Staff</NavLink>}
          {can('academics.manage', school.id) && <NavLink to="/setup">School set-up</NavLink>}
        </div>
        <div className="shell-links">
          <div className="shell-section">Administration</div>
          {me!.tenant.kind === 'group' && can('school.create') && <NavLink to="/schools">Schools</NavLink>}
          {can('user.read') && <NavLink to="/people">People</NavLink>}
          <NavLink to="/modules">Modules</NavLink>
          {me!.roles.some((r) => r.role !== 'guardian' && r.role !== 'student') && <NavLink to="/my-payslips">My payslips</NavLink>}
          <NavLink to="/account">Account security</NavLink>
        </div>
      </nav>
      <div className="shell-main">
        <header className="shell-top">
          <div style={{ flex: '1 1 200px' }}>
            {me!.schools.length > 1 ? (
              <label>
                <span className="sr-only">School</span>
                <select value={school.id} onChange={(e) => setSchoolId(e.target.value)} style={{ minHeight: 40, padding: '0 10px', border: '1px solid var(--line)', borderRadius: 8, font: '600 14px var(--font)', background: 'var(--surface)' }}>
                  {me!.schools.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </label>
            ) : (
              <strong>{school.name}</strong>
            )}
          </div>
          {!online ? (
            <Chip tone="warn">Offline{pending.length ? ` · ${pending.length} to sync` : ''}</Chip>
          ) : pending.length ? (
            <Chip tone="warn">Syncing {pending.length}…</Chip>
          ) : (
            <Chip tone="ok">All changes synced</Chip>
          )}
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

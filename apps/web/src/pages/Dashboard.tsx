import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { ChildSummary, ClassAttendance, SchoolOverview } from '@sms/shared';
import { Alert, Card, Chip, DataTable, PageHeader, Stat } from '@sms/ui';
import { api } from '../api';
import { useAuth } from '../auth';
import { useSchool } from '../school';

const STATUS_TONE = { present: 'ok', late: 'warn', absent: 'danger' } as const;
const STATUS_LABEL = { present: 'Present', late: 'Late', absent: 'Absent' } as const;
export const time = (iso: string) => new Date(iso).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });
export const longDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-NG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export function Dashboard() {
  const { can } = useAuth();
  const { school } = useSchool();
  return can('student.read', school.id) ? <StaffDashboard /> : <FamilyDashboard />;
}

/** Prototype screen 1: today's numbers and attendance by class. */
function StaffDashboard() {
  const { can } = useAuth();
  const { school } = useSchool();
  const overview = useQuery({ queryKey: ['overview', school.id], queryFn: () => api<SchoolOverview>(`/schools/${school.id}/overview`) });
  const attendance = useQuery({
    queryKey: ['attendance', school.id, 'today'],
    queryFn: () => api<{ date: string; classes: ClassAttendance[] }>(`/schools/${school.id}/attendance`),
    enabled: can('attendance.read', school.id),
  });
  const o = overview.data;
  const rate = o && o.today.marked ? `${Math.round(((o.today.present + o.today.late) / o.today.marked) * 100)}%` : '—';
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 'es'}`;

  return (
    <>
      <PageHeader
        title="Dashboard"
        subtitle={o ? longDate(o.today.date) : school.name}
        actions={
          <>
            {can('student.manage', school.id) && <Link className="btn btn-secondary" to="/students">Admit a student</Link>}
            {can('attendance.take', school.id) && <Link className="btn btn-primary" to="/attendance">Take attendance</Link>}
          </>
        }
      />
      {o && !o.hasCurrentSession && can('academics.manage', school.id) && (
        <Alert tone="warn">
          Start by creating the current academic session and your classes under <Link to="/setup">School set-up</Link>.
        </Alert>
      )}
      <div className="grid-stats">
        <Stat label="Students enrolled" value={o?.enrolled ?? '—'} note={o ? plural(o.classes, 'class') : undefined} />
        <Stat label="Present today" value={rate} note={o ? `${o.today.present + o.today.late} of ${o.today.marked} marked · ${plural(o.today.classesPending, 'class')} pending` : undefined} />
        <Stat label="Absent today" value={o?.today.absent ?? '—'} note={o ? `${o.today.late} late` : undefined} />
        <Stat label="Staff" value={o?.staff ?? '—'} note={can('staff.read', school.id) ? <Link to="/staff">View staff</Link> : undefined} />
      </div>
      {attendance.data && (
        <Card title="Attendance today by class" actions={<Link to="/attendance">All classes</Link>} pad={false}>
          <DataTable
            rows={attendance.data.classes}
            rowKey={(c) => c.classId}
            empty="No classes yet."
            columns={[
              { header: 'Class', width: '22%', rowHeader: true, cell: (c) => <Link to={`/attendance/${c.classId}`}>{c.className}</Link> },
              { header: 'Class teacher', width: '28%', cell: (c) => c.teacherNames.join(', ') || '—' },
              { header: 'Present', width: '12%', cell: (c) => (c.takenAt || c.present + c.late ? c.present + c.late : '—') },
              { header: 'Absent', width: '12%', cell: (c) => (c.takenAt ? c.absent : '—') },
              { header: 'Status', width: '26%', cell: (c) => <RegisterStatus c={c} /> },
            ]}
          />
        </Card>
      )}
    </>
  );
}

export function RegisterStatus({ c }: { c: ClassAttendance }) {
  if (c.enrolled === 0) return <Chip>No students</Chip>;
  if (c.takenAt) return <Chip tone="ok">Marked {time(c.takenAt)}{c.viaDevice ? ' · card' : ''}</Chip>;
  if (c.viaDevice) return <Chip tone="warn">{c.viaDevice} card taps · not confirmed</Chip>;
  return <Chip tone="warn">Not yet marked</Chip>;
}

/** Guardians and students: their children with today's mark. The fuller parent portal (results, fees) follows in later phases. */
function FamilyDashboard() {
  const children = useQuery({ queryKey: ['children'], queryFn: () => api<ChildSummary[]>('/my/children') });
  return (
    <>
      <PageHeader title="Your children" />
      {children.isLoading && <p className="muted">Loading…</p>}
      {children.data?.length === 0 && <p className="muted">No children are linked to your phone number yet. Ask the school office to check the number they hold.</p>}
      <div className="grid-stats">
        {(children.data ?? []).map((c) => (
          <Card key={c.studentId} title={c.name}>
            <div className="stack" style={{ gap: 10 }}>
              <p className="muted">{[c.className, c.schoolName].filter(Boolean).join(' · ')}</p>
              <div className="row" style={{ gap: 8 }}>
                <strong>Today</strong>
                {c.today ? <Chip tone={STATUS_TONE[c.today.status]}>{STATUS_LABEL[c.today.status]}</Chip> : <Chip>Not marked yet</Chip>}
              </div>
              {c.today && <p className="muted">{c.today.method === 'manual' ? 'Marked by the class teacher' : 'Recorded by card'} at {time(c.today.markedAt)}</p>}
              <p className="muted">This session: {c.term.present} present · {c.term.late} late · {c.term.absent} absent</p>
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}

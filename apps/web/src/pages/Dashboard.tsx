import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { naira, type ChildInvoice, type ChildSummary, type ClassAttendance, type NotificationRow, type PayStart, type SchoolOverview, type StudentResult } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, PageHeader, Stat } from '@sms/ui';
import { api } from '../api';
import { errorText } from '../school';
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

/** Guardians and students: prototype screen 8. Children with today's mark, published results, school messages. */
function FamilyDashboard() {
  const children = useQuery({ queryKey: ['children'], queryFn: () => api<ChildSummary[]>('/my/children') });
  return (
    <>
      <PageHeader title="Your children" />
      <Inbox />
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
              <ChildFees studentId={c.studentId} />
              <ChildResults studentId={c.studentId} />
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}

/** School messages: absences, published results. Opening the list marks everything as read. */
function Inbox() {
  const queryClient = useQueryClient();
  const notifications = useQuery({ queryKey: ['notifications'], queryFn: () => api<NotificationRow[]>('/my/notifications'), refetchInterval: 60_000 });
  const unread = (notifications.data ?? []).filter((n) => !n.readAt).length;
  const [open, setOpen] = useState(false);
  if (!notifications.data?.length) return null;
  return (
    <Card
      title={`School messages${unread ? ` · ${unread} new` : ''}`}
      actions={
        <button type="button" className="btn-link" onClick={async () => {
          if (!open && unread) {
            await api('/my/notifications/read', { method: 'POST' });
            void queryClient.invalidateQueries({ queryKey: ['notifications'] });
          }
          setOpen((v) => !v);
        }}>
          {open ? 'Hide' : 'Open'}
        </button>
      }
    >
      {open ? (
        <ul style={{ margin: 0, padding: 0, listStyle: 'none' }} className="stack">
          {notifications.data.slice(0, 15).map((n) => (
            <li key={n.id} style={{ paddingBottom: 10, borderBottom: '1px solid var(--line)' }}>
              <strong>{n.title}</strong> <span className="muted" style={{ fontSize: 12 }}>{new Date(n.createdAt).toLocaleString('en-NG')}</span>
              <div style={{ marginTop: 2 }}>{n.body}</div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{notifications.data[0]!.title}: {notifications.data[0]!.body}</p>
      )}
    </Card>
  );
}

/** Fees for one child: outstanding invoice with Pay now, past receipts. */
function ChildFees({ studentId }: { studentId: string }) {
  const queryClient = useQueryClient();
  const invoices = useQuery({ queryKey: ['childInvoices', studentId], queryFn: () => api<ChildInvoice[]>(`/my/children/${studentId}/invoices`) });
  const [error, setError] = useState<string | null>(null);
  const [showMethods, setShowMethods] = useState(false);
  const pay = useMutation({
    mutationFn: (body: { method: string }) => api<PayStart>(`/my/invoices/${open!.id}/pay`, { method: 'POST', body }),
    onSuccess: async (start) => {
      setError(null);
      if (start.simulated) {
        // Development only: settle in place of the provider's page, then refresh.
        await api(`/pay/simulate/${start.reference}`, { method: 'POST', auth: false });
        setShowMethods(false);
        void queryClient.invalidateQueries({ queryKey: ['childInvoices', studentId] });
        void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      } else {
        window.location.href = start.authorizationUrl; // Paystack's payment page
      }
    },
    onError: (err) => setError(errorText(err)),
  });
  const open = (invoices.data ?? []).find((i) => i.status !== 'paid');
  const receipts = (invoices.data ?? []).flatMap((i) => i.receipts);
  if (!invoices.data?.length) return null;
  return (
    <div style={{ paddingTop: 8, borderTop: '1px solid var(--line)' }} className="stack">
      {error && <Alert>{error}</Alert>}
      {open ? (
        <>
          <div className="row spread">
            <div>
              <strong>{naira(open.totalKobo - open.paidKobo)} due</strong>
              <div className="muted" style={{ fontSize: 13 }}>{open.number} · due {open.dueOn}{open.paidKobo > 0 ? ` · ${naira(open.paidKobo)} already paid` : ''}</div>
            </div>
            {open.overdue && <Chip tone="danger">Overdue</Chip>}
          </div>
          {!showMethods ? (
            <Button large onClick={() => setShowMethods(true)}>Pay now</Button>
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              <p className="muted" style={{ fontSize: 13 }}>{open.number} · paid securely through Paystack</p>
              <Button variant="secondary" disabled={pay.isPending} onClick={() => pay.mutate({ method: 'card' })}>Pay with card</Button>
              <Button variant="secondary" disabled={pay.isPending} onClick={() => pay.mutate({ method: 'transfer' })}>Pay by bank transfer</Button>
              <Button variant="secondary" disabled={pay.isPending} onClick={() => pay.mutate({ method: 'ussd' })}>Pay with USSD</Button>
              <button type="button" className="btn-link" onClick={() => setShowMethods(false)}>Cancel</button>
            </div>
          )}
        </>
      ) : (
        <p className="muted">Fees: paid in full. Thank you.</p>
      )}
      {receipts.length > 0 && (
        <p className="muted" style={{ fontSize: 13 }}>
          Receipts: {receipts.map((r) => `${r.number} (${naira(r.amountKobo)})`).join(', ')}
        </p>
      )}
    </div>
  );
}

function ChildResults({ studentId }: { studentId: string }) {
  const [open, setOpen] = useState(false);
  const results = useQuery({ queryKey: ['childResults', studentId], queryFn: () => api<StudentResult[]>(`/my/children/${studentId}/results`), enabled: open });
  return (
    <div>
      <button type="button" className="btn-link" onClick={() => setOpen((v) => !v)}>{open ? 'Hide results' : 'View results'}</button>
      {open && results.isLoading && <p className="muted">Loading…</p>}
      {open && results.data?.length === 0 && <p className="muted">No published results yet.</p>}
      {open &&
        (results.data ?? []).map((r) => (
          <div key={`${r.examId}:${r.version}`} style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--line)' }}>
            <strong>{r.examName}</strong>
            <div className="muted" style={{ fontSize: 13 }}>
              {r.termName} · average {r.average ?? '—'}%{r.position ? ` · position ${r.position} of ${r.classSize}` : ''}
            </div>
            <table style={{ marginTop: 6, borderCollapse: 'collapse', fontSize: 13, width: '100%' }}>
              <tbody>
                {r.lines.map((l) => (
                  <tr key={l.subjectName}>
                    <td style={{ padding: '2px 0' }}>{l.subjectName}</td>
                    <td style={{ textAlign: 'right' }}>{l.total ?? '—'}</td>
                    <td style={{ textAlign: 'right', paddingLeft: 10, fontWeight: 600 }}>{l.grade ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </div>
  );
}

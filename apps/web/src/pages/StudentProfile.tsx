import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { guardianInputSchema, type SchoolSetup, type StudentProfile } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, Field, SelectField } from '@sms/ui';
import { api } from '../api';
import { useAuth } from '../auth';
import { errorText } from '../school';

type Tab = 'overview' | 'attendance';
const TONE = { present: 'ok', late: 'warn', absent: 'danger' } as const;

/** Prototype screen 3, the record pattern: header, tabs, and actions that keep history instead of overwriting it. */
export function StudentProfilePage() {
  const { id } = useParams();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>('overview');
  const [error, setError] = useState<string | null>(null);
  const profile = useQuery({ queryKey: ['student', id], queryFn: () => api<StudentProfile>(`/students/${id}`) });
  const s = profile.data;
  const mayManage = !!s && can('student.manage', s.schoolId);
  const setup = useQuery({ queryKey: ['setup', s?.schoolId], queryFn: () => api<SchoolSetup>(`/schools/${s!.schoolId}/setup`), enabled: mayManage });

  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown }) => api(`/students/${id}${path}`, { method: 'POST', body }),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['student', id] });
      void queryClient.invalidateQueries({ queryKey: ['students'] });
    },
    onError: (err) => setError(errorText(err)),
  });

  if (profile.isLoading) return <p className="muted">Loading…</p>;
  if (!s) return <Alert>{errorText(profile.error)}</Alert>;

  return (
    <>
      <Link to="/students" style={{ textDecoration: 'none' }}>← Students</Link>
      {error && <Alert>{error}</Alert>}
      <div className="card card-pad row" style={{ gap: 20 }}>
        <div style={{ flex: '1 1 280px' }}>
          <h1 style={{ fontSize: 26 }}>{s.firstName} {s.otherNames ? `${s.otherNames} ` : ''}{s.lastName}</h1>
          <p className="muted" style={{ marginTop: 6 }}>
            {[s.admissionNo, s.className, s.houseName ? `${s.houseName} House` : null, `Born ${s.dateOfBirth}`, s.gender === 'female' ? 'Female' : 'Male'].filter(Boolean).join(' · ')}
          </p>
          <div className="row" style={{ gap: 8, marginTop: 10 }}>
            <Chip tone={s.status === 'enrolled' ? 'ok' : 'neutral'}>{s.status}</Chip>
            {s.cardUid ? <Chip tone="ok">Card {s.cardUid}</Chip> : <Chip>No card</Chip>}
            {s.consentGivenAt ? <Chip tone="ok">Consent on file</Chip> : <Chip tone="warn">No consent recorded</Chip>}
          </div>
        </div>
        {mayManage && s.status === 'enrolled' && setup.data && (
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <MoveClass classes={setup.data.classes} current={s.classId} onMove={(classId) => act.mutate({ path: '/move', body: { classId } })} />
            <Button variant="danger" onClick={() => { if (confirm(`Withdraw ${s.firstName} from the school? Their records are kept.`)) act.mutate({ path: '/withdraw', body: { outcome: 'withdrawn' } }); }}>Withdraw</Button>
          </div>
        )}
      </div>

      <div className="tabs" role="tablist" aria-label="Student record">
        <button role="tab" type="button" aria-selected={tab === 'overview'} onClick={() => setTab('overview')}>Overview</button>
        <button role="tab" type="button" aria-selected={tab === 'attendance'} onClick={() => setTab('attendance')}>Attendance</button>
      </div>

      {tab === 'overview' && (
        <div className="row" style={{ alignItems: 'flex-start', gap: 24 }}>
          <div className="stack" style={{ flex: '3 1 460px', minWidth: 0, gap: 24 }}>
            <Card title="Guardians" pad={false}>
              <DataTable
                rows={s.guardians}
                rowKey={(g) => g.userId}
                empty="No guardian on file."
                columns={[
                  { header: 'Name', width: '30%', rowHeader: true, cell: (g) => g.fullName },
                  { header: 'Relationship', width: '18%', cell: (g) => g.relationship },
                  { header: 'Phone', width: '24%', cell: (g) => g.phone ?? '—' },
                  { header: 'Access', width: '28%', cell: (g) => ['Portal', g.canPickUp ? 'pickup' : null, g.isFeePayer ? 'fee payer' : null].filter(Boolean).join(', ') },
                ]}
              />
              {mayManage && <div className="card-pad"><AddGuardian onAdd={(body) => act.mutateAsync({ path: '/guardians', body }).then(() => true, () => false)} /></div>}
            </Card>
            <Card title="Enrolment history" pad={false}>
              <DataTable
                rows={s.enrolments}
                rowKey={(e) => e.id}
                empty="No enrolment yet."
                columns={[
                  { header: 'Session', width: '24%', rowHeader: true, cell: (e) => e.sessionName },
                  { header: 'Class', width: '20%', cell: (e) => e.className },
                  { header: 'From', width: '20%', cell: (e) => e.startsOn },
                  { header: 'To', width: '18%', cell: (e) => e.endsOn ?? 'Current' },
                  { header: 'Outcome', width: '18%', cell: (e) => e.outcome ?? '—' },
                ]}
              />
            </Card>
          </div>
          <div style={{ flex: '2 1 300px', minWidth: 0 }}>
            <Card title="This session">
              <div className="stack" style={{ gap: 10 }}>
                <p><strong>{s.attendance.present + s.attendance.late}</strong> days present, {s.attendance.late} of them late</p>
                <p><strong>{s.attendance.absent}</strong> days absent</p>
                <p className="muted">{s.consentGivenAt ? `Consent given by ${s.consentBy ?? 'guardian'} on ${new Date(s.consentGivenAt).toLocaleDateString('en-NG')}.` : 'Guardian consent has not been recorded for this student.'}</p>
              </div>
            </Card>
          </div>
        </div>
      )}

      {tab === 'attendance' && (
        <Card title="Last 14 marks" pad={false}>
          <DataTable
            rows={s.attendance.recent}
            rowKey={(m) => m.date}
            empty="No attendance recorded yet."
            columns={[
              { header: 'Date', width: '40%', rowHeader: true, cell: (m) => m.date },
              { header: 'Mark', width: '30%', cell: (m) => <Chip tone={TONE[m.status]}>{m.status}</Chip> },
              { header: 'Captured by', width: '30%', cell: (m) => (m.method === 'manual' ? 'Teacher' : m.method === 'rfid' ? 'Card reader' : 'QR code') },
            ]}
          />
        </Card>
      )}
    </>
  );
}

function MoveClass({ classes, current, onMove }: { classes: SchoolSetup['classes']; current: string | null; onMove: (classId: string) => void }) {
  const [classId, setClassId] = useState(current ?? '');
  return (
    <>
      <SelectField label="Class" value={classId} onChange={(e) => setClassId(e.target.value)}>
        {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </SelectField>
      <Button variant="secondary" disabled={!classId || classId === current} onClick={() => onMove(classId)} style={{ minHeight: 44 }}>Move class</Button>
    </>
  );
}

function AddGuardian({ onAdd }: { onAdd: (body: unknown) => Promise<boolean> }) {
  const [f, setF] = useState({ fullName: '', phone: '', relationship: 'Guardian' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const parsed = guardianInputSchema.safeParse(f);
    if (!parsed.success) return setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    setErrors({});
    if (await onAdd(parsed.data)) setF({ fullName: '', phone: '', relationship: 'Guardian' });
  };
  return (
    <form className="row" style={{ alignItems: 'flex-start' }} onSubmit={submit} noValidate>
      <div style={{ flex: '2 1 180px' }}><Field label="Guardian name" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} error={errors.fullName} /></div>
      <div style={{ flex: '1 1 150px' }}><Field label="Phone" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} error={errors.phone} /></div>
      <div style={{ flex: '1 1 130px' }}><Field label="Relationship" value={f.relationship} onChange={(e) => setF({ ...f, relationship: e.target.value })} /></div>
      <Button type="submit" variant="secondary" style={{ minHeight: 44, marginTop: 24 }}>Add guardian</Button>
    </form>
  );
}

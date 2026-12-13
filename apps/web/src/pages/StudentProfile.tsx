import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { guardianInputSchema, type SchoolSetup, type StudentDocument, type StudentProfile, type StudentResult } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, Field, SelectField } from '@sms/ui';
import { api } from '../api';
import { useAuth } from '../auth';
import { errorText } from '../school';

type Tab = 'overview' | 'attendance' | 'results' | 'documents';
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
        <button role="tab" type="button" aria-selected={tab === 'results'} onClick={() => setTab('results')}>Results</button>
        <button role="tab" type="button" aria-selected={tab === 'documents'} onClick={() => setTab('documents')}>Documents</button>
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

      {tab === 'results' && <ResultsTab studentId={s.id} />}
      {tab === 'documents' && <DocumentsTab studentId={s.id} mayManage={mayManage} />}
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

function ResultsTab({ studentId }: { studentId: string }) {
  const results = useQuery({ queryKey: ['results', studentId], queryFn: () => api<StudentResult[]>(`/students/${studentId}/results`) });
  if (results.isLoading) return <p className="muted">Loading…</p>;
  if (!results.data?.length) return <p className="muted card card-pad">No published results yet. Results appear here once the principal publishes an exam.</p>;
  return (
    <>
      {results.data.map((r) => (
        <Card key={`${r.examId}:${r.version}`} title={`${r.examName} · ${r.sessionName} ${r.termName}`} pad={false}>
          <div className="card-pad row" style={{ paddingBottom: 0 }}>
            <Chip tone="ok">Average {r.average ?? '—'}%</Chip>
            {r.position && <Chip tone="neutral">Position {r.position} of {r.classSize} in {r.className}</Chip>}
            <Chip tone="neutral">Version {r.version} · {r.publishedAt.slice(0, 10)}</Chip>
          </div>
          <DataTable
            rows={r.lines}
            rowKey={(l) => l.subjectName}
            empty="No subjects."
            columns={[
              { header: 'Subject', width: '34%', rowHeader: true, cell: (l) => l.subjectName },
              { header: 'CA', width: '14%', cell: (l) => l.ca ?? '—' },
              { header: 'Exam', width: '14%', cell: (l) => l.exam ?? '—' },
              { header: 'Total', width: '14%', cell: (l) => l.total ?? '—' },
              { header: 'Grade', width: '24%', cell: (l) => (l.grade ? `${l.grade} · ${l.remark ?? ''}` : '—') },
            ]}
          />
        </Card>
      ))}
    </>
  );
}

const DOC_KINDS: Record<string, string> = { birth_certificate: 'Birth certificate', previous_report: 'Previous school report', medical: 'Medical', photo: 'Photo', other: 'Other' };

function DocumentsTab({ studentId, mayManage }: { studentId: string; mayManage: boolean }) {
  const queryClient = useQueryClient();
  const docs = useQuery({ queryKey: ['documents', studentId], queryFn: () => api<StudentDocument[]>(`/students/${studentId}/documents`) });
  const [kind, setKind] = useState('other');
  const [error, setError] = useState<string | null>(null);

  async function act(action: () => Promise<void>) {
    try {
      setError(null);
      await action();
      void queryClient.invalidateQueries({ queryKey: ['documents', studentId] });
    } catch (err) {
      setError(errorText(err));
    }
  }

  const upload = (file: File) =>
    act(async () => {
      if (file.size > 5 * 1024 * 1024) throw new Error('Files can be up to 5 MB');
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      await api(`/students/${studentId}/documents`, {
        method: 'POST',
        body: { kind, fileName: file.name, contentType: file.type || 'application/octet-stream', data: btoa(binary) },
      });
    });

  const download = (doc: StudentDocument) =>
    act(async () => {
      const blob = await api<Blob>(`/students/${studentId}/documents/${doc.id}`, { raw: true });
      const url = URL.createObjectURL(blob);
      const link = Object.assign(document.createElement('a'), { href: url, download: doc.fileName });
      link.click();
      URL.revokeObjectURL(url);
    });

  return (
    <Card title="Documents" pad={false}>
      {error && <div className="card-pad"><Alert>{error}</Alert></div>}
      <DataTable
        rows={docs.data ?? []}
        rowKey={(d) => d.id}
        empty={docs.isLoading ? 'Loading…' : 'Nothing uploaded yet.'}
        columns={[
          { header: 'File', width: '34%', rowHeader: true, cell: (d) => d.fileName },
          { header: 'Type', width: '20%', cell: (d) => DOC_KINDS[d.kind] ?? d.kind },
          { header: 'Size', width: '12%', cell: (d) => `${Math.max(1, Math.round(d.size / 1024))} KB` },
          { header: 'Uploaded', width: '16%', cell: (d) => `${d.createdAt.slice(0, 10)}${d.uploadedBy ? ` · ${d.uploadedBy}` : ''}` },
          {
            header: 'Actions',
            width: '18%',
            cell: (d) => (
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn-link" style={{ minHeight: 32 }} onClick={() => download(d)}>Download</button>
                {mayManage && (
                  <button type="button" className="btn-link" style={{ minHeight: 32, color: 'var(--danger)' }}
                    onClick={() => { if (confirm(`Delete ${d.fileName}?`)) void act(() => api(`/students/${studentId}/documents/${d.id}`, { method: 'DELETE' })); }}>
                    Delete
                  </button>
                )}
              </div>
            ),
          },
        ]}
      />
      {mayManage && (
        <div className="card-pad row" style={{ alignItems: 'flex-end', borderTop: '1px solid var(--line)' }}>
          <div style={{ flex: '0 1 220px' }}>
            <SelectField label="Document type" value={kind} onChange={(e) => setKind(e.target.value)}>
              {Object.entries(DOC_KINDS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </SelectField>
          </div>
          <label className="field" style={{ flex: '1 1 240px' }}>
            Upload a file (up to 5 MB)
            <input type="file" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ''; }} />
          </label>
        </div>
      )}
    </Card>
  );
}

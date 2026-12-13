import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { admitStudentSchema, type Page, type SchoolSetup, type StudentRow } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, Field, PageHeader, SelectField } from '@sms/ui';
import { api } from '../api';
import { useAuth } from '../auth';
import { errorText, fieldErrors, useSchool } from '../school';

/** Prototype screen 2, the list pattern: filters, table, pagination, and the admission form. */
export function Students() {
  const { can } = useAuth();
  const { school } = useSchool();
  const [q, setQ] = useState('');
  const [classId, setClassId] = useState('');
  const [status, setStatus] = useState('enrolled');
  const [page, setPage] = useState(1);
  const [admitting, setAdmitting] = useState(false);
  const setup = useQuery({ queryKey: ['setup', school.id], queryFn: () => api<SchoolSetup>(`/schools/${school.id}/setup`) });
  const params = new URLSearchParams({ status, page: String(page), ...(q ? { q } : {}), ...(classId ? { classId } : {}) });
  const list = useQuery({
    queryKey: ['students', school.id, params.toString()],
    queryFn: () => api<Page<StudentRow>>(`/schools/${school.id}/students?${params}`),
    placeholderData: (prev) => prev,
  });
  const mayManage = can('student.manage', school.id);
  const data = list.data;
  const last = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1); };

  return (
    <>
      <PageHeader
        title="Students"
        subtitle={data ? `${data.total} ${status}` : undefined}
        actions={
          mayManage ? (
            <>
              <Link className="btn btn-secondary" to="/students/import">Import spreadsheet</Link>
              <Button onClick={() => setAdmitting((v) => !v)}>{admitting ? 'Close form' : 'Admit a student'}</Button>
            </>
          ) : undefined
        }
      />
      {admitting && setup.data && <AdmitForm setup={setup.data} onDone={() => setAdmitting(false)} />}
      <div className="card card-pad row" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: '2 1 240px' }}><Field label="Search" type="search" placeholder="Name or admission number" value={q} onChange={(e) => reset(setQ)(e.target.value)} /></div>
        <div style={{ flex: '1 1 160px' }}>
          <SelectField label="Class" value={classId} onChange={(e) => reset(setClassId)(e.target.value)}>
            <option value="">All classes</option>
            {(setup.data?.classes ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </SelectField>
        </div>
        <div style={{ flex: '1 1 160px' }}>
          <SelectField label="Status" value={status} onChange={(e) => reset(setStatus)(e.target.value)}>
            <option value="enrolled">Enrolled</option>
            <option value="withdrawn">Withdrawn</option>
            <option value="graduated">Graduated</option>
          </SelectField>
        </div>
      </div>
      {list.error && <Alert>{errorText(list.error)}</Alert>}
      <Card pad={false}>
        <DataTable
          rows={data?.items ?? []}
          rowKey={(s) => s.id}
          empty={list.isLoading ? 'Loading…' : 'No students match.'}
          columns={[
            { header: 'Admission no.', width: '16%', cell: (s) => s.admissionNo },
            { header: 'Name', width: '26%', rowHeader: true, cell: (s) => <Link to={`/students/${s.id}`}>{s.lastName}, {s.firstName}</Link> },
            { header: 'Class', width: '14%', cell: (s) => s.className ?? '—' },
            { header: 'House', width: '12%', cell: (s) => s.houseName ?? '—' },
            { header: 'Guardian', width: '22%', cell: (s) => s.guardianName ?? <Chip tone="warn">None on file</Chip> },
            { header: 'Status', width: '10%', cell: (s) => <Chip tone={s.status === 'enrolled' ? 'ok' : 'neutral'}>{s.status}</Chip> },
          ]}
        />
        {data && data.total > 0 && (
          <div className="row spread card-pad" style={{ borderTop: '1px solid var(--line)' }}>
            <span className="muted">Showing {(data.page - 1) * data.pageSize + 1} to {Math.min(data.page * data.pageSize, data.total)} of {data.total}</span>
            <div className="row" style={{ gap: 8 }}>
              <Button variant="quiet" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <Button variant="quiet" disabled={page >= last} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          </div>
        )}
      </Card>
    </>
  );
}

function AdmitForm({ setup, onDone }: { setup: SchoolSetup; onDone: () => void }) {
  const { school } = useSchool();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [f, setF] = useState({ firstName: '', lastName: '', otherNames: '', dateOfBirth: '', gender: 'female', classId: setup.classes[0]?.id ?? '', houseId: '', admissionNo: '', cardUid: '', gName: '', gPhone: '', gRelationship: 'Mother', consent: false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));
  const admit = useMutation({
    mutationFn: (body: unknown) => api<{ id: string }>(`/schools/${school.id}/students`, { method: 'POST', body }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['students', school.id] });
      void queryClient.invalidateQueries({ queryKey: ['overview', school.id] });
      onDone();
      navigate(`/students/${res.id}`);
    },
    onError: (err) => setErrors(fieldErrors(err)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = admitStudentSchema.safeParse({
      firstName: f.firstName, lastName: f.lastName, otherNames: f.otherNames, dateOfBirth: f.dateOfBirth, gender: f.gender, classId: f.classId,
      houseId: f.houseId || null, admissionNo: f.admissionNo, cardUid: f.cardUid,
      guardian: f.gName || f.gPhone ? { fullName: f.gName, phone: f.gPhone, relationship: f.gRelationship, isFeePayer: true } : undefined,
      consentGiven: f.consent,
    });
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[i.path.length - 1]), i.message])));
      return;
    }
    setErrors({});
    admit.mutate(parsed.data);
  }

  if (setup.classes.length === 0 || !setup.sessions.some((s) => s.isCurrent)) {
    return <Alert tone="warn">Create the current session and at least one class under <Link to="/setup">School set-up</Link> before admitting students.</Alert>;
  }
  return (
    <Card title="Admit a student">
      <form className="stack" onSubmit={submit} noValidate>
        {admit.error && <Alert>{errorText(admit.error)}</Alert>}
        <div className="form-grid">
          <Field label="First name" value={f.firstName} onChange={set('firstName')} error={errors.firstName} required />
          <Field label="Last name" value={f.lastName} onChange={set('lastName')} error={errors.lastName} required />
          <Field label="Other names" value={f.otherNames} onChange={set('otherNames')} />
          <Field label="Date of birth" type="date" value={f.dateOfBirth} onChange={set('dateOfBirth')} error={errors.dateOfBirth} required />
          <SelectField label="Gender" value={f.gender} onChange={set('gender')}><option value="female">Female</option><option value="male">Male</option></SelectField>
          <SelectField label="Class" value={f.classId} onChange={set('classId')}>{setup.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</SelectField>
          <SelectField label="House" value={f.houseId} onChange={set('houseId')}><option value="">None</option>{setup.houses.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</SelectField>
          <Field label="Admission number" hint="Leave blank to assign the next number" value={f.admissionNo} onChange={set('admissionNo')} />
          <Field label="Card number" hint="Optional: the number on the student's RFID card" value={f.cardUid} onChange={set('cardUid')} />
        </div>
        <h3 style={{ fontSize: 15 }}>Parent or guardian</h3>
        <div className="form-grid">
          <Field label="Full name" value={f.gName} onChange={set('gName')} error={errors.fullName} />
          <Field label="Phone" type="tel" hint="They sign in with a code sent to this number" value={f.gPhone} onChange={set('gPhone')} error={errors.phone} />
          <Field label="Relationship" value={f.gRelationship} onChange={set('gRelationship')} />
        </div>
        <label className="row" style={{ gap: 10, alignItems: 'flex-start', fontWeight: 400 }}>
          <input type="checkbox" checked={f.consent} onChange={(e) => setF((v) => ({ ...v, consent: e.target.checked }))} style={{ width: 20, height: 20, marginTop: 2 }} />
          <span>The parent or guardian has agreed to the school keeping this child's records, including storage outside Nigeria.</span>
        </label>
        <div className="row"><Button type="submit" disabled={admit.isPending}>Admit student</Button><Button variant="quiet" onClick={onDone}>Cancel</Button></div>
      </form>
    </Card>
  );
}

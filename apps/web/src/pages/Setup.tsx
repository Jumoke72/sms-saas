import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import type { DeviceInfo, SchoolSetup, StaffRow } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, Field, PageHeader, SelectField } from '@sms/ui';
import { api } from '../api';
import { errorText, useSchool } from '../school';

/** Organisation set-up: the session, classes, houses, subjects, class teachers and card readers everything else hangs off. */
export function Setup() {
  const { school } = useSchool();
  const base = `/schools/${school.id}`;
  const queryClient = useQueryClient();
  const setup = useQuery({ queryKey: ['setup', school.id], queryFn: () => api<SchoolSetup>(`${base}/setup`) });
  const staff = useQuery({ queryKey: ['staff', school.id], queryFn: () => api<StaffRow[]>(`${base}/staff`) });
  const devices = useQuery({ queryKey: ['devices', school.id], queryFn: () => api<DeviceInfo[]>(`${base}/devices`) });
  const [error, setError] = useState<string | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: ({ path, body, method }: { path: string; body?: unknown; method?: 'POST' | 'DELETE' }) => api<{ key?: string }>(base + path, { method: method ?? 'POST', body }),
    onSuccess: (res) => {
      setError(null);
      if (res?.key) setNewKey(res.key);
      void queryClient.invalidateQueries({ queryKey: ['setup', school.id] });
      void queryClient.invalidateQueries({ queryKey: ['devices', school.id] });
      void queryClient.invalidateQueries({ queryKey: ['overview', school.id] });
    },
    onError: (err) => setError(errorText(err)),
  });
  const post = (path: string, body: unknown) => save.mutateAsync({ path, body }).then(() => true, () => false);

  const s = setup.data;
  const current = s?.sessions.find((x) => x.isCurrent);
  const teachers = (staff.data ?? []).filter((p) => p.role === 'teacher');

  return (
    <>
      <PageHeader title="School set-up" subtitle="Set these once at the start of a session. Students, attendance and results all depend on them." />
      {error && <Alert>{error}</Alert>}
      {setup.isLoading && <p className="muted">Loading…</p>}
      {s && (
        <>
          <Card title="Academic session and terms">
            <div className="stack">
              {s.sessions.length === 0 && <p className="muted">No session yet. Create the current one to begin.</p>}
              {s.sessions.map((x) => (
                <div key={x.id}>
                  <div className="row" style={{ gap: 8 }}>
                    <strong>{x.name}</strong>
                    <span className="muted">{x.startsOn} to {x.endsOn}</span>
                    {x.isCurrent && <Chip tone="ok">Current</Chip>}
                  </div>
                  <div className="row" style={{ gap: 6, marginTop: 6 }}>
                    {x.terms.map((t) => (
                      <Chip key={t.id} tone={t.isCurrent ? 'ok' : 'neutral'}>{t.name} · {t.startsOn} to {t.endsOn}</Chip>
                    ))}
                  </div>
                </div>
              ))}
              <InlineForm
                button="Add session"
                fields={[{ key: 'name', label: 'Session name', placeholder: '2026/2027' }, { key: 'startsOn', label: 'Starts', type: 'date' }, { key: 'endsOn', label: 'Ends', type: 'date' }]}
                onSubmit={(v) => post('/sessions', { ...v, makeCurrent: true })}
              />
              {current && (
                <InlineForm
                  button={`Add term to ${current.name}`}
                  fields={[{ key: 'name', label: 'Term name', placeholder: 'First term' }, { key: 'startsOn', label: 'Starts', type: 'date' }, { key: 'endsOn', label: 'Ends', type: 'date' }]}
                  onSubmit={(v) => post(`/sessions/${current.id}/terms`, { ...v, makeCurrent: true })}
                />
              )}
            </div>
          </Card>

          <Card title="Classes and class teachers" pad={false}>
            <DataTable
              rows={s.classes}
              rowKey={(c) => c.id}
              empty="No classes yet."
              columns={[
                { header: 'Class', width: '20%', rowHeader: true, cell: (c) => c.name },
                { header: 'Students', width: '12%', cell: (c) => c.enrolled },
                {
                  header: 'Teachers',
                  width: '38%',
                  cell: (c) => (
                    <div className="row" style={{ gap: 6 }}>
                      {c.teachers.map((t) => (
                        <Chip key={t.assignmentId} tone="ok">
                          {t.teacherName}
                          {t.subjectName ? ` · ${t.subjectName}` : ' · class teacher'}{' '}
                          <button type="button" aria-label={`Remove ${t.teacherName}`} onClick={() => save.mutate({ path: `/teaching-assignments/${t.assignmentId}`, method: 'DELETE' })} style={{ border: 0, background: 'none', cursor: 'pointer', color: 'inherit', fontWeight: 700 }}>×</button>
                        </Chip>
                      ))}
                      {c.teachers.length === 0 && <span className="muted">None assigned</span>}
                    </div>
                  ),
                },
                {
                  header: 'Assign',
                  width: '30%',
                  cell: (c) =>
                    !current ? <span className="muted">Needs a session</span> : teachers.length === 0 ? <span className="muted">Add teachers under Staff</span> : (
                      <AssignTeacher teachers={teachers} subjects={s.subjects} onAssign={(teacherId, subjectId) => save.mutate({ path: `/classes/${c.id}/teachers`, body: { teacherId, subjectId } })} />
                    ),
                },
              ]}
            />
            <div className="card-pad">
              <InlineForm button="Add class" fields={[{ key: 'name', label: 'Class name', placeholder: 'JSS 1A' }, { key: 'level', label: 'Level (for ordering)', type: 'number', optional: true }]} onSubmit={(v) => post('/classes', { name: v.name, level: v.level ? Number(v.level) : undefined })} />
            </div>
          </Card>

          <div className="row" style={{ alignItems: 'flex-start', gap: 24 }}>
            <div style={{ flex: '1 1 320px', minWidth: 0 }}>
              <Card title="Houses">
                <div className="stack">
                  <div className="row" style={{ gap: 6 }}>{s.houses.map((h) => <Chip key={h.id}>{h.name}</Chip>)}{s.houses.length === 0 && <span className="muted">None yet</span>}</div>
                  <InlineForm button="Add house" fields={[{ key: 'name', label: 'House name', placeholder: 'Blue' }]} onSubmit={(v) => post('/houses', v)} />
                </div>
              </Card>
            </div>
            <div style={{ flex: '1 1 320px', minWidth: 0 }}>
              <Card title="Subjects">
                <div className="stack">
                  <div className="row" style={{ gap: 6 }}>{s.subjects.map((x) => <Chip key={x.id}>{x.name}{x.code ? ` (${x.code})` : ''}</Chip>)}{s.subjects.length === 0 && <span className="muted">None yet</span>}</div>
                  <InlineForm button="Add subject" fields={[{ key: 'name', label: 'Subject', placeholder: 'Mathematics' }, { key: 'code', label: 'Code', placeholder: 'MTH', optional: true }]} onSubmit={(v) => post('/subjects', { name: v.name, code: v.code || undefined })} />
                </div>
              </Card>
            </div>
          </div>

          <Card title="Card readers">
            <div className="stack">
              <p className="muted">A reader at the gate posts each card tap to the system. Students are marked present, or late after 08:00; the class teacher can still correct any mark.</p>
              {newKey && (
                <Alert tone="warn">
                  Copy this key into the reader now. It is shown only once: <code style={{ wordBreak: 'break-all' }}>{newKey}</code>
                </Alert>
              )}
              <div className="row" style={{ gap: 6 }}>
                {(devices.data ?? []).map((d) => (
                  <Chip key={d.id} tone={d.lastSeenAt ? 'ok' : 'neutral'}>{d.name} · {d.lastSeenAt ? `last seen ${new Date(d.lastSeenAt).toLocaleString('en-NG')}` : 'never connected'}</Chip>
                ))}
                {devices.data?.length === 0 && <span className="muted">No readers registered</span>}
              </div>
              <InlineForm button="Register reader" fields={[{ key: 'name', label: 'Reader name', placeholder: 'Main gate' }]} onSubmit={(v) => post('/devices', { name: v.name, kind: 'rfid' })} />
            </div>
          </Card>
        </>
      )}
    </>
  );
}

interface FieldDef { key: string; label: string; type?: string; placeholder?: string; optional?: boolean }

/** A one-row form that clears itself when the save succeeds. */
function InlineForm({ fields, button, onSubmit }: { fields: FieldDef[]; button: string; onSubmit: (values: Record<string, string>) => Promise<boolean> }): ReactNode {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    if (await onSubmit(values)) setValues({});
    setBusy(false);
  };
  return (
    <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={submit}>
      {fields.map((f) => (
        <div key={f.key} style={{ flex: '1 1 160px' }}>
          <Field label={f.label} type={f.type} placeholder={f.placeholder} required={!f.optional} value={values[f.key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} />
        </div>
      ))}
      <Button type="submit" variant="secondary" disabled={busy} style={{ minHeight: 44 }}>{button}</Button>
    </form>
  );
}

function AssignTeacher({ teachers, subjects, onAssign }: { teachers: StaffRow[]; subjects: SchoolSetup['subjects']; onAssign: (teacherId: string, subjectId: string | null) => void }) {
  const [teacherId, setTeacherId] = useState(teachers[0]?.userId ?? '');
  const [subjectId, setSubjectId] = useState('');
  return (
    <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
      <SelectField label="" aria-label="Teacher" value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
        {teachers.map((t) => <option key={t.userId} value={t.userId}>{t.fullName}</option>)}
      </SelectField>
      <SelectField label="" aria-label="Subject" value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
        <option value="">Class teacher</option>
        {subjects.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </SelectField>
      <Button variant="secondary" onClick={() => onAssign(teacherId, subjectId || null)} style={{ minHeight: 44 }}>Assign</Button>
    </div>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { DAYS, type SchoolSetup, type StaffRow, type TimetableView } from '@sms/shared';
import { Alert, Button, Card, Field, PageHeader, SelectField } from '@sms/ui';
import { api } from '../api';
import { useAuth } from '../auth';
import { errorText, useSchool } from '../school';

/** The weekly grid per class. Administrators place lessons; clashes are refused by the server with a plain reason. */
export function Timetable() {
  const { can } = useAuth();
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const setup = useQuery({ queryKey: ['setup', school.id], queryFn: () => api<SchoolSetup>(`/schools/${school.id}/setup`) });
  const staff = useQuery({ queryKey: ['staff', school.id], queryFn: () => api<StaffRow[]>(`/schools/${school.id}/staff`), enabled: can('staff.read', school.id) });
  const [classId, setClassId] = useState('');
  const chosen = classId || setup.data?.classes[0]?.id || '';
  const timetable = useQuery({ queryKey: ['timetable', chosen], queryFn: () => api<TimetableView>(`/classes/${chosen}/timetable`), enabled: !!chosen });
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ day: number; periodId: string } | null>(null);
  const mayManage = can('timetable.manage', school.id);
  const teachers = (staff.data ?? []).filter((s) => s.role === 'teacher');

  const save = useMutation({
    mutationFn: (body: { day: number; periodId: string; subjectId: string; teacherId: string | null; room?: string }) =>
      api(`/classes/${chosen}/timetable`, { method: 'POST', body }),
    onSuccess: () => {
      setError(null);
      setEditing(null);
      void queryClient.invalidateQueries({ queryKey: ['timetable', chosen] });
    },
    onError: (err) => setError(errorText(err)),
  });
  const remove = useMutation({
    mutationFn: (entryId: string) => api(`/timetable/${entryId}`, { method: 'DELETE' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['timetable', chosen] }),
  });

  const t = timetable.data;
  const cell = (day: number, periodId: string) => t?.entries.find((e) => e.day === day && e.periodId === periodId);

  return (
    <>
      <PageHeader title="Timetable" subtitle="One week, repeated. A teacher or a room can only be in one place at a time." />
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: '0 1 240px' }}>
          <SelectField label="Class" value={chosen} onChange={(e) => setClassId(e.target.value)}>
            {(setup.data?.classes ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </SelectField>
        </div>
        {mayManage && <AddPeriod schoolId={school.id} />}
      </div>
      {error && <Alert>{error}</Alert>}
      {t && t.periods.length === 0 && <Alert tone="warn">Add the day's periods first, for example Period 1 from 08:00 to 08:40.</Alert>}
      {t && t.periods.length > 0 && (
        <Card pad={false}>
          <div className="table-wrap">
            <table className="table" style={{ minWidth: 760 }}>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '15%' }}>Period</th>
                  {DAYS.map((d) => <th key={d} scope="col" style={{ width: '17%' }}>{d}</th>)}
                </tr>
              </thead>
              <tbody>
                {t.periods.map((p) => (
                  <tr key={p.id}>
                    <th scope="row">{p.name}<div className="muted" style={{ fontWeight: 400, fontSize: 12 }}>{p.startsAt.slice(0, 5)}–{p.endsAt.slice(0, 5)}</div></th>
                    {DAYS.map((_, i) => {
                      const day = i + 1;
                      const entry = cell(day, p.id);
                      const isEditing = editing?.day === day && editing.periodId === p.id;
                      return (
                        <td key={day} style={{ verticalAlign: 'top' }}>
                          {isEditing && setup.data ? (
                            <CellEditor
                              subjects={setup.data.subjects}
                              teachers={teachers}
                              initial={entry}
                              busy={save.isPending}
                              onCancel={() => setEditing(null)}
                              onSave={(v) => save.mutate({ day, periodId: p.id, ...v })}
                            />
                          ) : entry ? (
                            <div>
                              <strong>{entry.subjectName}</strong>
                              <div className="muted" style={{ fontSize: 12 }}>{[entry.teacherName, entry.room].filter(Boolean).join(' · ') || '—'}</div>
                              {mayManage && (
                                <div className="row" style={{ gap: 8, marginTop: 4 }}>
                                  <button type="button" className="btn-link" style={{ minHeight: 28, fontSize: 12 }} onClick={() => setEditing({ day, periodId: p.id })}>Change</button>
                                  <button type="button" className="btn-link" style={{ minHeight: 28, fontSize: 12, color: 'var(--danger)' }} onClick={() => remove.mutate(entry.id)}>Clear</button>
                                </div>
                              )}
                            </div>
                          ) : mayManage ? (
                            <button type="button" className="btn-link" style={{ minHeight: 32, fontSize: 13 }} onClick={() => setEditing({ day, periodId: p.id })}>+ Add</button>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}

function CellEditor({ subjects, teachers, initial, busy, onSave, onCancel }: {
  subjects: SchoolSetup['subjects'];
  teachers: StaffRow[];
  initial?: { subjectName: string; teacherId: string | null; room: string | null };
  busy: boolean;
  onSave: (v: { subjectId: string; teacherId: string | null; room?: string }) => void;
  onCancel: () => void;
}) {
  const [subjectId, setSubjectId] = useState(subjects.find((s) => s.name === initial?.subjectName)?.id ?? subjects[0]?.id ?? '');
  const [teacherId, setTeacherId] = useState(initial?.teacherId ?? '');
  const [room, setRoom] = useState(initial?.room ?? '');
  return (
    <div className="stack" style={{ gap: 6 }}>
      <SelectField label="Subject" value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
        {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </SelectField>
      <SelectField label="Teacher" value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
        <option value="">None</option>
        {teachers.map((t) => <option key={t.userId} value={t.userId}>{t.fullName}</option>)}
      </SelectField>
      <Field label="Room" value={room} onChange={(e) => setRoom(e.target.value)} />
      <div className="row" style={{ gap: 6 }}>
        <Button disabled={!subjectId || busy} onClick={() => onSave({ subjectId, teacherId: teacherId || null, room: room || undefined })} style={{ minHeight: 36 }}>Save</Button>
        <Button variant="quiet" onClick={onCancel} style={{ minHeight: 36 }}>Cancel</Button>
      </div>
    </div>
  );
}

function AddPeriod({ schoolId }: { schoolId: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: '', startsAt: '', endsAt: '' });
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => api(`/schools/${schoolId}/periods`, { method: 'POST', body: f }),
    onSuccess: () => {
      setOpen(false);
      setF({ name: '', startsAt: '', endsAt: '' });
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['timetable'] });
    },
    onError: (err) => setError(errorText(err)),
  });
  if (!open) return <Button variant="secondary" onClick={() => setOpen(true)}>Add period</Button>;
  return (
    <div className="row" style={{ alignItems: 'flex-end' }}>
      <Field label="Period name" placeholder="Period 1" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={error ?? undefined} />
      <Field label="Starts" type="time" value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} />
      <Field label="Ends" type="time" value={f.endsAt} onChange={(e) => setF({ ...f, endsAt: e.target.value })} />
      <Button disabled={!f.name || !f.startsAt || !f.endsAt || add.isPending} onClick={() => add.mutate()} style={{ minHeight: 44 }}>Add</Button>
      <Button variant="quiet" onClick={() => setOpen(false)} style={{ minHeight: 44 }}>Cancel</Button>
    </div>
  );
}

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { AttendanceStatus, RegisterInput, RegisterView } from '@sms/shared';
import { Alert, Button } from '@sms/ui';
import { ApiError, api } from '../api';
import { useAuth } from '../auth';
import { cacheSet, cachedGet, enqueue, useOnline, usePending } from '../offline';
import { errorText, useSchool } from '../school';
import { longDate, time } from './Dashboard';

const OPTIONS: { status: AttendanceStatus; letter: string; label: string; colour: string; tint: string }[] = [
  { status: 'present', letter: 'P', label: 'Present', colour: 'var(--accent)', tint: 'var(--accent-tint)' },
  { status: 'late', letter: 'L', label: 'Late', colour: 'var(--warn)', tint: 'var(--warn-tint)' },
  { status: 'absent', letter: 'A', label: 'Absent', colour: 'var(--danger)', tint: 'var(--danger-tint)' },
];

/**
 * Prototype screen 7, the phone task pattern: one job, large targets, works offline.
 * Everyone starts as present (or as their card tap says); the teacher changes only the exceptions.
 */
export function Register() {
  const { classId } = useParams();
  const { can } = useAuth();
  const { school } = useSchool();
  const online = useOnline();
  const pending = usePending();
  const queryClient = useQueryClient();
  const key = `register.${classId}`;
  const view = useQuery({ queryKey: ['register', classId], queryFn: () => cachedGet<RegisterView>(key, `/classes/${classId}/register`), networkMode: 'always' });
  const [marks, setMarks] = useState<Record<string, AttendanceStatus>>({});
  const [saved, setSaved] = useState<'server' | 'device' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const data = view.data?.data;
  const mayTake = can('attendance.take', school.id);
  const waiting = pending.find((p) => p.classId === classId && p.body.date === data?.date);

  useEffect(() => {
    if (!data) return;
    // A save still waiting on this device is the freshest truth; otherwise use what the server holds.
    const queued = Object.fromEntries((waiting?.body.marks ?? []).map((m) => [m.studentId, m.status]));
    setMarks(Object.fromEntries(data.students.map((s) => [s.id, queued[s.id] ?? s.status ?? 'present'])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.classId, data?.date, data?.takenAt]);

  if (view.isLoading) return <p className="muted">Loading…</p>;
  if (!data) return <Alert>{errorText(view.error)}</Alert>;

  const count = (s: AttendanceStatus) => Object.values(marks).filter((v) => v === s).length;

  async function save() {
    setBusy(true);
    setError(null);
    const body: RegisterInput = {
      date: data!.date,
      takenAt: new Date().toISOString(),
      clientId: crypto.randomUUID(),
      marks: data!.students.map((s) => ({ studentId: s.id, status: marks[s.id] ?? 'present', note: undefined })),
    };
    const remember = (takenAt: string | null) =>
      cacheSet(key, { ...data!, takenAt, students: data!.students.map((s) => ({ ...s, status: marks[s.id] ?? 'present', method: 'manual' })) });
    try {
      const fresh = await api<RegisterView>(`/classes/${classId}/register`, { method: 'PUT', body });
      cacheSet(key, fresh);
      setSaved('server');
      void queryClient.invalidateQueries({ queryKey: ['attendance'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        enqueue({ classId: classId!, className: data!.className, body });
        remember(data!.takenAt);
        setSaved('device');
      } else setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ maxWidth: 560, width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <Link to="/attendance" style={{ textDecoration: 'none' }}>← Classes</Link>
        <h1 style={{ fontSize: 22, marginTop: 6 }}>{data.className} attendance</h1>
        <p className="muted">{longDate(data.date)} · morning register{data.takenAt ? ` · last saved ${time(data.takenAt)}` : ''}</p>
      </div>
      {(!online || view.data?.stale) && (
        <Alert tone="warn"><strong>You are offline.</strong> Marks are saved on this phone and sent when you reconnect.</Alert>
      )}
      {error && <Alert>{error}</Alert>}
      <div className="row" style={{ gap: 8 }}>
        {OPTIONS.map((o) => (
          <div key={o.status} className="card" style={{ flex: 1, padding: '8px 10px' }}>
            <div className="muted" style={{ fontSize: 12 }}>{o.label}</div>
            <div style={{ fontSize: 18, fontWeight: 600 }}>{count(o.status)}</div>
          </div>
        ))}
      </div>
      <div className="stack" style={{ gap: 8 }}>
        {data.students.map((s) => (
          <div key={s.id} className="card row" style={{ padding: '8px 8px 8px 12px', gap: 8, flexWrap: 'nowrap' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 600 }}>{s.name}</div>
              <div className="muted" style={{ fontSize: 12 }}>
                {s.method && s.method !== 'manual' && s.markedAt ? `Card tap ${time(s.markedAt)}` : s.admissionNo}
              </div>
            </div>
            {OPTIONS.map((o) => {
              const on = marks[s.id] === o.status;
              return (
                <button
                  key={o.status}
                  type="button"
                  aria-label={`${o.label}: ${s.name}`}
                  aria-pressed={on}
                  disabled={!mayTake}
                  onClick={() => { setMarks((m) => ({ ...m, [s.id]: o.status })); setSaved(null); }}
                  style={{ width: 46, height: 46, borderRadius: 8, font: '600 15px var(--font)', cursor: mayTake ? 'pointer' : 'default', border: `1px solid ${on ? o.colour : 'var(--line)'}`, background: on ? o.tint : 'var(--surface)', color: on ? o.colour : 'var(--muted)' }}
                >
                  {o.letter}
                </button>
              );
            })}
          </div>
        ))}
        {data.students.length === 0 && <p className="muted">No students are enrolled in this class.</p>}
      </div>
      {mayTake && data.students.length > 0 && (
        <div style={{ position: 'sticky', bottom: 0, background: 'var(--ground)', padding: '12px 0 4px' }} className="stack">
          <Button large disabled={busy} onClick={save}>
            {saved === 'server' ? 'Saved' : saved === 'device' || waiting ? 'Saved on this phone' : 'Save attendance'}
          </Button>
          <p className="muted" style={{ textAlign: 'center', fontSize: 13 }}>
            {saved === 'device' || waiting ? 'Waiting to sync. Keep the app installed and it will send itself.' : 'Guardians of absent students are alerted once messaging is switched on.'}
          </p>
        </div>
      )}
    </div>
  );
}

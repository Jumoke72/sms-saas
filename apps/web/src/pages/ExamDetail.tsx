import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { ExamDetailView, SchoolSetup, ScoreRow } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, PageHeader, SelectField } from '@sms/ui';
import { api } from '../api';
import { useAuth } from '../auth';
import { errorText, useSchool } from '../school';
import { STATUS_LABEL, STATUS_TONE } from './Exams';

/** Prototype screen 4: the result workflow. Score entry by teachers, computation, the principal's approval. */
export function ExamDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const exam = useQuery({ queryKey: ['exam', id], queryFn: () => api<ExamDetailView>(`/exams/${id}`) });
  const [error, setError] = useState<string | null>(null);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['exam', id] });
    void queryClient.invalidateQueries({ queryKey: ['exams', school.id] });
    void queryClient.invalidateQueries({ queryKey: ['scores', id] });
  };
  const act = useMutation({
    mutationFn: (action: 'compute' | 'publish' | 'reopen') => api(`/exams/${id}/${action}`, { method: 'POST' }),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (err) => setError(errorText(err)),
  });

  const e = exam.data;
  if (exam.isLoading) return <p className="muted">Loading…</p>;
  if (!e) return <Alert>{errorText(exam.error)}</Alert>;

  const steps = [
    { label: 'Exam creation', who: 'School administrator', done: true },
    { label: 'Score entry', who: 'Subject teachers', done: e.status !== 'open' },
    { label: 'Validation and computation', who: 'Automatic', done: e.status !== 'open' },
    { label: 'Approval and publishing', who: 'Principal', done: e.status === 'published' },
  ];
  const current = steps.findIndex((s) => !s.done);

  return (
    <>
      <Link to="/exams" style={{ textDecoration: 'none' }}>← Examinations</Link>
      <PageHeader
        title={e.name}
        subtitle={`${e.sessionName} · ${e.termName} · continuous assessment ${e.caWeight}%, examination ${e.examWeight}%`}
        actions={
          <>
            {can('exam.manage', school.id) && e.status !== 'published' && (
              <Button variant="secondary" disabled={act.isPending} onClick={() => act.mutate('compute')}>{e.status === 'computed' ? 'Recompute' : 'Compute results'}</Button>
            )}
            {can('exam.approve', school.id) && e.status === 'computed' && (
              <Button disabled={act.isPending} onClick={() => act.mutate('publish')}>Approve and publish</Button>
            )}
            {can('exam.approve', school.id) && e.status === 'published' && (
              <Button variant="danger" disabled={act.isPending} onClick={() => { if (confirm('Reopen for corrections? Guardians keep seeing the current results until you publish a new version.')) act.mutate('reopen'); }}>
                Reopen for corrections
              </Button>
            )}
          </>
        }
      />
      {error && <Alert>{error}</Alert>}
      <ol aria-label="Result workflow" style={{ margin: 0, padding: 0, listStyle: 'none' }} className="row">
        {steps.map((s, i) => (
          <li key={s.label} className="card" style={{ flex: '1 1 150px', padding: '10px 12px', borderColor: i === current ? 'var(--accent)' : undefined, background: i === current ? 'var(--accent-tint)' : undefined }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: s.done ? 'var(--accent-dark)' : 'var(--muted)' }}>{s.done ? 'Done' : i === current ? 'In progress' : 'Not started'}</div>
            <div style={{ fontWeight: 600, marginTop: 2 }}>{s.label}</div>
            <div className="muted" style={{ fontSize: 12 }}>{s.who}</div>
          </li>
        ))}
      </ol>
      <div className="row" style={{ gap: 8 }}>
        <Chip tone={STATUS_TONE[e.status]}>{STATUS_LABEL[e.status]}</Chip>
        {e.version > 0 && <Chip tone="ok">Version {e.version}{e.publishedAt ? ` · published ${e.publishedAt.slice(0, 10)}` : ''}</Chip>}
      </div>
      {e.status === 'computed' && e.problems.length > 0 && (
        <Alert tone="warn">
          Missing scores: {e.problems.map((p) => `${p.className} ${p.subjectName} (${p.missing})`).join(', ')}. You can still publish, but those students get no grade in that subject.
        </Alert>
      )}
      <Card title="Subjects entered" pad={false}>
        <DataTable
          rows={e.subjects}
          rowKey={(s) => `${s.classId}:${s.subjectId}`}
          empty="No scores entered yet. Teachers enter them below."
          columns={[
            { header: 'Class', width: '20%', rowHeader: true, cell: (s) => s.className },
            { header: 'Subject', width: '30%', cell: (s) => s.subjectName },
            { header: 'Entered', width: '25%', cell: (s) => `${s.entered} of ${s.expected}` },
            { header: 'Complete', width: '25%', cell: (s) => (s.complete >= s.expected ? <Chip tone="ok">Complete</Chip> : <Chip tone="warn">{s.expected - s.complete} missing</Chip>) },
          ]}
        />
      </Card>
      {can('exam.score', school.id) && e.status !== 'published' && <ScoreEntry examId={e.id} caWeight={e.caWeight} examWeight={e.examWeight} onSaved={refresh} />}
    </>
  );
}

function ScoreEntry({ examId, caWeight, examWeight, onSaved }: { examId: string; caWeight: number; examWeight: number; onSaved: () => void }) {
  const { school } = useSchool();
  const setup = useQuery({ queryKey: ['setup', school.id], queryFn: () => api<SchoolSetup>(`/schools/${school.id}/setup`) });
  const [classId, setClassId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const chosenClass = classId || setup.data?.classes[0]?.id || '';
  const chosenSubject = subjectId || setup.data?.subjects[0]?.id || '';
  const grid = useQuery({
    queryKey: ['scores', examId, chosenClass, chosenSubject],
    queryFn: () => api<ScoreRow[]>(`/exams/${examId}/scores?classId=${chosenClass}&subjectId=${chosenSubject}`),
    enabled: !!chosenClass && !!chosenSubject,
  });
  const [edits, setEdits] = useState<Record<string, { ca: string; exam: string }>>({});
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  const value = (row: ScoreRow, field: 'ca' | 'exam') => edits[row.studentId]?.[field] ?? (row[field] === null ? '' : String(row[field]));
  const save = useMutation({
    mutationFn: () =>
      api(`/exams/${examId}/scores`, {
        method: 'PUT',
        body: {
          classId: chosenClass,
          subjectId: chosenSubject,
          scores: (grid.data ?? []).map((row) => ({
            studentId: row.studentId,
            ca: value(row, 'ca') === '' ? null : Number(value(row, 'ca')),
            exam: value(row, 'exam') === '' ? null : Number(value(row, 'exam')),
          })),
        },
      }),
    onSuccess: () => {
      setError(null);
      setEdits({});
      setSavedAt(new Date().toLocaleTimeString());
      void grid.refetch();
      onSaved();
    },
    onError: (err) => setError(errorText(err)),
  });

  return (
    <Card title="Score entry">
      <div className="stack">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <div style={{ flex: '0 1 200px' }}>
            <SelectField label="Class" value={chosenClass} onChange={(e) => { setClassId(e.target.value); setEdits({}); }}>
              {(setup.data?.classes ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </SelectField>
          </div>
          <div style={{ flex: '0 1 220px' }}>
            <SelectField label="Subject" value={chosenSubject} onChange={(e) => { setSubjectId(e.target.value); setEdits({}); }}>
              {(setup.data?.subjects ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          </div>
          <Button disabled={save.isPending || !grid.data?.length} onClick={() => save.mutate()} style={{ minHeight: 44 }}>Save scores</Button>
          {savedAt && <span className="muted">Saved {savedAt}</span>}
        </div>
        {error && <Alert>{error}</Alert>}
        {grid.error && <Alert>{errorText(grid.error)}</Alert>}
        <div className="table-wrap">
          <table className="table" style={{ minWidth: 560 }}>
            <thead>
              <tr>
                <th scope="col" style={{ width: '34%' }}>Student</th>
                <th scope="col" style={{ width: '16%' }}>CA / {caWeight}</th>
                <th scope="col" style={{ width: '16%' }}>Exam / {examWeight}</th>
                <th scope="col" style={{ width: '14%' }}>Total</th>
                <th scope="col" style={{ width: '20%' }}>Grade</th>
              </tr>
            </thead>
            <tbody>
              {(grid.data ?? []).map((row) => (
                <tr key={row.studentId}>
                  <th scope="row">{row.name}<div className="muted" style={{ fontWeight: 400, fontSize: 12 }}>{row.admissionNo}</div></th>
                  {(['ca', 'exam'] as const).map((field) => (
                    <td key={field}>
                      <label>
                        <span className="sr-only">{field === 'ca' ? 'Continuous assessment' : 'Exam score'}: {row.name}</span>
                        <input
                          inputMode="decimal"
                          value={value(row, field)}
                          onChange={(ev) => setEdits((m) => ({ ...m, [row.studentId]: { ca: value(row, 'ca'), exam: value(row, 'exam'), [field]: ev.target.value } }))}
                          style={{ width: 72, minHeight: 38, padding: '0 8px', border: '1px solid var(--line-strong)', borderRadius: 6, font: '14px var(--font)', textAlign: 'right' }}
                        />
                      </label>
                    </td>
                  ))}
                  <td>{row.total ?? '—'}</td>
                  <td>{row.grade ? <Chip tone={row.grade.startsWith('F') ? 'danger' : 'ok'}>{row.grade}</Chip> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {grid.data?.length === 0 && <p className="muted">No students are enrolled in this class.</p>}
      </div>
    </Card>
  );
}

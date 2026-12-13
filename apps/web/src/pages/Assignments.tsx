import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type FormEvent } from 'react';
import { assignmentSchema, type AssignmentRow, type AssignmentScoreRow, type SchoolSetup } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, Field, PageHeader, SelectField } from '@sms/ui';
import { api } from '../api';
import { errorText, fieldErrors, useSchool } from '../school';
import { fmtDate, inDays } from './addons.js';

const BLANK = { classId: '', subjectId: '', title: '', instructions: '', dueOn: inDays(7), maxScore: '10' };

/** Assignments: teachers set work for their own classes and grade the roster in one grid. */
export function Assignments() {
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ['assignments', school.id], queryFn: () => api<AssignmentRow[]>(`/schools/${school.id}/assignments`) });
  const setup = useQuery({ queryKey: ['setup', school.id], queryFn: () => api<SchoolSetup>(`/schools/${school.id}/setup`) });
  const [openId, setOpenId] = useState<string | null>(null);
  const [form, setForm] = useState(BLANK);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const create = useMutation({
    mutationFn: (body: unknown) => api(`/schools/${school.id}/assignments`, { method: 'POST', body }),
    onSuccess: () => {
      setForm(BLANK);
      void queryClient.invalidateQueries({ queryKey: ['assignments', school.id] });
    },
    onError: (err) => setErrors(fieldErrors(err)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = assignmentSchema.safeParse({
      classId: form.classId,
      subjectId: form.subjectId,
      title: form.title,
      instructions: form.instructions || undefined,
      dueOn: form.dueOn,
      maxScore: Number(form.maxScore) || 10,
    });
    if (!parsed.success) return setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    setErrors({});
    create.mutate(parsed.data);
  }

  const open = (list.data ?? []).find((a) => a.id === openId) ?? null;

  return (
    <>
      <PageHeader title="Assignments" subtitle="Set work for a class, collect it, and grade the roster in one grid." />
      {create.isError && <Alert>{errorText(create.error)}</Alert>}
      <div className="two-col">
        <Card title="Set work">
          <form onSubmit={submit} className="stack">
            <Field label="Title" value={form.title} onChange={(e) => setForm((v) => ({ ...v, title: e.target.value }))} error={errors.title} />
            <div className="grid-2">
              <SelectField label="Class" value={form.classId} onChange={(e) => setForm((v) => ({ ...v, classId: e.target.value }))} error={errors.classId}>
                <option value="">Choose…</option>
                {(setup.data?.classes ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </SelectField>
              <SelectField label="Subject" value={form.subjectId} onChange={(e) => setForm((v) => ({ ...v, subjectId: e.target.value }))} error={errors.subjectId}>
                <option value="">Choose…</option>
                {(setup.data?.subjects ?? []).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </SelectField>
            </div>
            <div className="grid-2">
              <Field label="Due" type="date" value={form.dueOn} onChange={(e) => setForm((v) => ({ ...v, dueOn: e.target.value }))} error={errors.dueOn} />
              <Field label="Marked out of" type="number" min={1} max={100} value={form.maxScore} onChange={(e) => setForm((v) => ({ ...v, maxScore: e.target.value }))} error={errors.maxScore} />
            </div>
            <Field label="Instructions (optional)" value={form.instructions} onChange={(e) => setForm((v) => ({ ...v, instructions: e.target.value }))} />
            <Button type="submit" disabled={create.isPending}>Set assignment</Button>
          </form>
          <DataTable<AssignmentRow>
            columns={[
              { header: 'Assignment', cell: (a) => <>{a.title}<span className="muted"> — {a.className}, {a.subjectName}</span></> },
              { header: 'Due', cell: (a) => fmtDate(a.dueOn) },
              { header: 'Handed in', cell: (a) => `${a.submitted} of ${a.enrolled}` },
              { header: '', cell: (a) => <Button variant="quiet" onClick={() => setOpenId(a.id)}>Grade</Button> },
            ]}
            rows={list.data ?? []}
            rowKey={(a) => a.id}
            empty="No assignments yet."
          />
        </Card>
        {open ? <GradeGrid key={open.id} assignment={open} onDone={() => setOpenId(null)} /> : (
          <Card title="Grading">
            <p className="muted">Pick an assignment on the left to grade it.</p>
          </Card>
        )}
      </div>
    </>
  );
}

function GradeGrid({ assignment, onDone }: { assignment: AssignmentRow; onDone: () => void }) {
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const grid = useQuery({ queryKey: ['scores', assignment.id], queryFn: () => api<AssignmentScoreRow[]>(`/assignments/${assignment.id}/scores`) });
  const [edits, setEdits] = useState<Record<string, { submitted: boolean; score: string }>>({});

  const rows = useMemo(
    () =>
      (grid.data ?? []).map((r) => ({
        ...r,
        submitted: edits[r.studentId]?.submitted ?? r.submitted,
        scoreText: edits[r.studentId]?.score ?? (r.score === null ? '' : String(r.score)),
      })),
    [grid.data, edits],
  );

  const save = useMutation({
    mutationFn: () =>
      api(`/assignments/${assignment.id}/scores`, {
        method: 'PUT',
        body: { scores: rows.map((r) => ({ studentId: r.studentId, submitted: r.submitted, score: r.scoreText === '' ? null : Number(r.scoreText) })) },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['scores', assignment.id] });
      void queryClient.invalidateQueries({ queryKey: ['assignments', school.id] });
    },
  });

  const edit = (id: string, patch: Partial<{ submitted: boolean; score: string }>) =>
    setEdits((v) => {
      const row = rows.find((r) => r.studentId === id)!;
      return { ...v, [id]: { submitted: row.submitted, score: row.scoreText, ...v[id], ...patch } };
    });

  return (
    <Card
      title={`Grading: ${assignment.title}`}
      actions={
        <span className="row-actions">
          <Button variant="quiet" onClick={onDone}>Close</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || rows.length === 0}>Save grades</Button>
        </span>
      }
    >
      {save.isError && <Alert>{errorText(save.error)}</Alert>}
      {save.isSuccess && <Alert tone="ok">Saved.</Alert>}
      <p className="muted">Marked out of {assignment.maxScore}. Leave the score blank where there is nothing to grade yet.</p>
      <DataTable<(typeof rows)[number]>
        columns={[
          { header: 'Student', cell: (r) => <>{r.name} <span className="muted">({r.admissionNo})</span></> },
          {
            header: 'Handed in',
            cell: (r) => (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <input type="checkbox" checked={r.submitted} onChange={(e) => edit(r.studentId, { submitted: e.target.checked })} />
                {r.submitted ? <Chip tone="ok">In</Chip> : <Chip>Not yet</Chip>}
              </label>
            ),
          },
          {
            header: `Score / ${assignment.maxScore}`,
            cell: (r) => (
              <input
                className="input"
                style={{ width: 80 }}
                type="number"
                min={0}
                max={assignment.maxScore}
                value={r.scoreText}
                onChange={(e) => edit(r.studentId, { score: e.target.value })}
              />
            ),
          },
        ]}
        rows={rows}
        rowKey={(r) => r.studentId}
        empty="Nobody is enrolled in this class."
      />
    </Card>
  );
}

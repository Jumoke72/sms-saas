import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { ExamRow, SchoolSetup } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, Field, PageHeader, SelectField } from '@sms/ui';
import { api } from '../api';
import { useAuth } from '../auth';
import { errorText, useSchool } from '../school';

export const STATUS_LABEL = { open: 'Score entry', computed: 'Awaiting approval', published: 'Published' } as const;
export const STATUS_TONE = { open: 'warn', computed: 'warn', published: 'ok' } as const;

export function Exams() {
  const { can } = useAuth();
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const exams = useQuery({ queryKey: ['exams', school.id], queryFn: () => api<ExamRow[]>(`/schools/${school.id}/exams`) });
  const setup = useQuery({ queryKey: ['setup', school.id], queryFn: () => api<SchoolSetup>(`/schools/${school.id}/setup`) });
  const [open, setOpen] = useState(false);
  const terms = (setup.data?.sessions ?? []).flatMap((s) => s.terms.map((t) => ({ id: t.id, label: `${s.name} · ${t.name}` })));
  const [f, setF] = useState({ name: '', termId: '', caWeight: '40', examWeight: '60' });
  const create = useMutation({
    mutationFn: () =>
      api(`/schools/${school.id}/exams`, {
        method: 'POST',
        body: { name: f.name, termId: f.termId || terms[0]?.id, caWeight: Number(f.caWeight), examWeight: Number(f.examWeight) },
      }),
    onSuccess: () => {
      setOpen(false);
      setF({ name: '', termId: '', caWeight: '40', examWeight: '60' });
      void queryClient.invalidateQueries({ queryKey: ['exams', school.id] });
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    create.mutate();
  }

  return (
    <>
      <PageHeader
        title="Examinations"
        subtitle="Score entry, checks, approval and publishing, one exam per term."
        actions={can('exam.manage', school.id) ? <Button onClick={() => setOpen((v) => !v)}>{open ? 'Close form' : 'New exam'}</Button> : undefined}
      />
      {open && (
        <Card title="Create an exam">
          <form className="stack" onSubmit={submit}>
            {create.error && <Alert>{errorText(create.error)}</Alert>}
            {terms.length === 0 && <Alert tone="warn">Create a session and term under School set-up first.</Alert>}
            <div className="form-grid">
              <Field label="Name" placeholder="First term examination" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
              <SelectField label="Term" value={f.termId || terms[0]?.id || ''} onChange={(e) => setF({ ...f, termId: e.target.value })}>
                {terms.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </SelectField>
              <Field label="Continuous assessment out of" type="number" value={f.caWeight} onChange={(e) => setF({ ...f, caWeight: e.target.value, examWeight: String(100 - Number(e.target.value)) })} />
              <Field label="Examination out of" type="number" value={f.examWeight} onChange={(e) => setF({ ...f, examWeight: e.target.value, caWeight: String(100 - Number(e.target.value)) })} />
            </div>
            <div><Button type="submit" disabled={!f.name || terms.length === 0 || create.isPending}>Create exam</Button></div>
          </form>
        </Card>
      )}
      <Card pad={false}>
        <DataTable
          rows={exams.data ?? []}
          rowKey={(e) => e.id}
          empty={exams.isLoading ? 'Loading…' : 'No exams yet.'}
          columns={[
            { header: 'Exam', width: '30%', rowHeader: true, cell: (e) => <Link to={`/exams/${e.id}`}>{e.name}</Link> },
            { header: 'Term', width: '26%', cell: (e) => `${e.sessionName} · ${e.termName}` },
            { header: 'Weights', width: '16%', cell: (e) => `CA ${e.caWeight} · Exam ${e.examWeight}` },
            { header: 'Status', width: '18%', cell: (e) => <Chip tone={STATUS_TONE[e.status]}>{STATUS_LABEL[e.status]}{e.version > 1 ? ` · v${e.version}` : ''}</Chip> },
            { header: 'Published', width: '10%', cell: (e) => (e.publishedAt ? e.publishedAt.slice(0, 10) : '—') },
          ]}
        />
      </Card>
    </>
  );
}

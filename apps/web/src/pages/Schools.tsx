import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { createSchoolSchema, mergeInSchema, type MergeReport, type SchoolSummary } from '@sms/shared';
import { Alert, Button, Card, DataTable, Field, PageHeader } from '@sms/ui';
import { api } from '../api';
import { useAuth } from '../auth';
import { errorText, fieldErrors } from '../school';

const BLANK_MERGE = { slug: '', adminEmail: '', adminPassword: '' };

/** Group administration: the schools in the group, starting a new one, and bringing in a standalone school. */
export function Schools() {
  const { refresh } = useAuth();
  const queryClient = useQueryClient();
  const schools = useQuery({ queryKey: ['schools'], queryFn: () => api<SchoolSummary[]>('/schools') });

  const [addForm, setAddForm] = useState({ name: '', code: '' });
  const [addErrors, setAddErrors] = useState<Record<string, string>>({});
  const [mergeForm, setMergeForm] = useState(BLANK_MERGE);
  const [mergeErrors, setMergeErrors] = useState<Record<string, string>>({});
  const [merged, setMerged] = useState<MergeReport | null>(null);

  const done = () => {
    void queryClient.invalidateQueries({ queryKey: ['schools'] });
    void refresh?.();
  };

  const add = useMutation({
    mutationFn: (body: unknown) => api('/schools', { method: 'POST', body }),
    onSuccess: () => {
      setAddForm({ name: '', code: '' });
      done();
    },
    onError: (err) => setAddErrors(fieldErrors(err)),
  });

  const mergeIn = useMutation({
    mutationFn: (body: unknown) => api<MergeReport>('/schools/merge-in', { method: 'POST', body }),
    onSuccess: (report) => {
      setMergeForm(BLANK_MERGE);
      setMerged(report);
      done();
    },
    onError: (err) => setMergeErrors(fieldErrors(err)),
  });

  function submitAdd(e: FormEvent) {
    e.preventDefault();
    const parsed = createSchoolSchema.safeParse({ name: addForm.name, code: addForm.code || undefined });
    if (!parsed.success) return setAddErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    setAddErrors({});
    add.mutate(parsed.data);
  }

  function submitMerge(e: FormEvent) {
    e.preventDefault();
    const parsed = mergeInSchema.safeParse(mergeForm);
    if (!parsed.success) return setMergeErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    setMergeErrors({});
    setMerged(null);
    mergeIn.mutate(parsed.data);
  }

  return (
    <>
      <PageHeader title="Schools" subtitle="The schools in this group. Start a new one, or bring in a school that already runs on its own." />
      <div className="two-col">
        <Card title="Schools in the group">
          <DataTable<SchoolSummary>
            columns={[
              { header: 'School', cell: (s) => s.name },
              { header: 'Code', cell: (s) => s.code ?? '—' },
            ]}
            rows={schools.data ?? []}
            rowKey={(s) => s.id}
            empty="No schools yet."
          />
          <form onSubmit={submitAdd} className="stack" style={{ marginTop: 12 }}>
            {add.isError && <Alert>{errorText(add.error)}</Alert>}
            <div className="grid-2">
              <Field label="School name" value={addForm.name} onChange={(e) => setAddForm((v) => ({ ...v, name: e.target.value }))} error={addErrors.name} />
              <Field label="Short code (optional)" value={addForm.code} onChange={(e) => setAddForm((v) => ({ ...v, code: e.target.value }))} error={addErrors.code} />
            </div>
            <Button type="submit" disabled={add.isPending}>Add school</Button>
          </form>
        </Card>
        <Card title="Bring in a standalone school">
          <p className="muted">
            Moves a school that signed up on its own into this group, with its students, records and accounts intact.
            Its administrator consents by entering their own sign-in here; their school address stops working and
            everyone signs in at this group's address afterwards, with the same passwords.
          </p>
          {mergeIn.isError && <Alert>{errorText(mergeIn.error)}</Alert>}
          {merged && (
            <Alert tone="ok">
              {merged.schoolName} is now part of this group: {merged.movedRows.toLocaleString()} records moved
              {merged.mergedAccounts > 0 ? `, ${merged.mergedAccounts} duplicate account${merged.mergedAccounts > 1 ? 's' : ''} folded in` : ''}.
            </Alert>
          )}
          <form onSubmit={submitMerge} className="stack">
            <Field
              label="School address"
              hint="The first part of the school's sign-in address, e.g. sunrise for sunrise.yourdomain.ng"
              value={mergeForm.slug}
              onChange={(e) => setMergeForm((v) => ({ ...v, slug: e.target.value.trim().toLowerCase() }))}
              error={mergeErrors.slug}
            />
            <Field
              label="School administrator's email"
              type="email"
              value={mergeForm.adminEmail}
              onChange={(e) => setMergeForm((v) => ({ ...v, adminEmail: e.target.value }))}
              error={mergeErrors.adminEmail}
            />
            <Field
              label="School administrator's password"
              type="password"
              hint="The administrator of the joining school enters this themselves: both sides consent to the move."
              value={mergeForm.adminPassword}
              onChange={(e) => setMergeForm((v) => ({ ...v, adminPassword: e.target.value }))}
              error={mergeErrors.adminPassword}
            />
            <Button type="submit" disabled={mergeIn.isPending}>
              {mergeIn.isPending ? 'Moving the school…' : 'Bring the school in'}
            </Button>
          </form>
        </Card>
      </div>
    </>
  );
}

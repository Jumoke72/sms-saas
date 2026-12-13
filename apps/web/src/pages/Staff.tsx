import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { EMPLOYMENT_TYPES, ROLE_LABELS, STAFF_ROLES, addStaffSchema, type StaffRow } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, Field, PageHeader, SelectField } from '@sms/ui';
import { api } from '../api';
import { useAuth } from '../auth';
import { errorText, fieldErrors, useSchool } from '../school';

const EMPLOYMENT_LABEL: Record<string, string> = { full_time: 'Full time', part_time: 'Part time', contract: 'Contract' };
const BLANK = { fullName: '', email: '', phone: '', role: 'teacher', password: '', staffNo: '', jobTitle: '', employmentType: 'full_time', startedOn: '' };

/** Staff records: the list pattern again, with the form that creates the sign-in, role and record together. */
export function Staff() {
  const { can } = useAuth();
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const staff = useQuery({ queryKey: ['staff', school.id], queryFn: () => api<StaffRow[]>(`/schools/${school.id}/staff`) });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(BLANK);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));

  const add = useMutation({
    mutationFn: (body: unknown) => api(`/schools/${school.id}/staff`, { method: 'POST', body }),
    onSuccess: () => {
      setF(BLANK);
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['staff', school.id] });
      void queryClient.invalidateQueries({ queryKey: ['overview', school.id] });
    },
    onError: (err) => setErrors(fieldErrors(err)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = addStaffSchema.safeParse({ ...f, phone: f.phone || undefined, startedOn: f.startedOn || undefined });
    if (!parsed.success) return setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    setErrors({});
    add.mutate(parsed.data);
  }

  return (
    <>
      <PageHeader
        title="Staff"
        subtitle={staff.data ? `${staff.data.length} people` : undefined}
        actions={can('staff.manage', school.id) ? <Button onClick={() => setOpen((v) => !v)}>{open ? 'Close form' : 'Add staff'}</Button> : undefined}
      />
      {open && (
        <Card title="Add a member of staff">
          <form className="stack" onSubmit={submit} noValidate>
            {add.error && <Alert>{errorText(add.error)}</Alert>}
            <div className="form-grid">
              <Field label="Full name" value={f.fullName} onChange={set('fullName')} error={errors.fullName} required />
              <SelectField label="Role" value={f.role} onChange={set('role')}>{STAFF_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}</SelectField>
              <Field label="Job title" placeholder="Teacher, Mathematics" value={f.jobTitle} onChange={set('jobTitle')} />
              <Field label="Email" type="email" hint="Used to sign in" value={f.email} onChange={set('email')} error={errors.email} required />
              <Field label="Phone" type="tel" value={f.phone} onChange={set('phone')} error={errors.phone} />
              <Field label="Initial password" type="password" autoComplete="new-password" hint="At least 10 characters. Share it privately." value={f.password} onChange={set('password')} error={errors.password} required />
              <Field label="Staff number" value={f.staffNo} onChange={set('staffNo')} />
              <SelectField label="Employment" value={f.employmentType} onChange={set('employmentType')}>{EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{EMPLOYMENT_LABEL[t]}</option>)}</SelectField>
              <Field label="Start date" type="date" value={f.startedOn} onChange={set('startedOn')} error={errors.startedOn} />
            </div>
            <div><Button type="submit" disabled={add.isPending}>Add staff</Button></div>
          </form>
        </Card>
      )}
      {staff.error && <Alert>{errorText(staff.error)}</Alert>}
      <Card pad={false}>
        <DataTable
          rows={staff.data ?? []}
          rowKey={(p) => `${p.userId}:${p.role}`}
          empty={staff.isLoading ? 'Loading…' : 'No staff yet.'}
          columns={[
            { header: 'Name', width: '24%', rowHeader: true, cell: (p) => p.fullName },
            { header: 'Role', width: '18%', cell: (p) => <Chip tone="ok">{ROLE_LABELS[p.role]}</Chip> },
            { header: 'Job title', width: '18%', cell: (p) => p.jobTitle ?? '—' },
            { header: 'Email', width: '22%', cell: (p) => p.email ?? '—' },
            { header: 'Employment', width: '10%', cell: (p) => (p.employmentType ? EMPLOYMENT_LABEL[p.employmentType] : '—') },
            { header: 'Staff no.', width: '8%', cell: (p) => p.staffNo ?? '—' },
          ]}
        />
      </Card>
    </>
  );
}

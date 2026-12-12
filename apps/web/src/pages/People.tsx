import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { PASSWORD_ROLES, ROLES, ROLE_LABELS, inviteUserSchema, type Role, type UserSummary } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, Field, PageHeader, SelectField } from '@sms/ui';
import { ApiError, api } from '../api';
import { useAuth } from '../auth';

/** The list pattern (prototype screen 2) applied to people with access, plus the form that adds one. */
export function People() {
  const { me, can } = useAuth();
  const queryClient = useQueryClient();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<UserSummary[]>('/users') });
  const schoolName = (id: string | null) => (id ? (me!.schools.find((s) => s.id === id)?.name ?? 'School') : 'All schools');

  const tenantWide = me!.roles.some((r) => r.role === 'district_admin');
  const roleChoices = ROLES.filter((r) => r !== 'district_admin' || tenantWide);
  const [form, setForm] = useState({ fullName: '', email: '', phone: '', role: 'teacher' as Role, schoolId: me!.schools[0]?.id ?? '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<string | null>(null);
  const needsPassword = PASSWORD_ROLES.includes(form.role);

  const invite = useMutation({
    mutationFn: (body: unknown) => api<UserSummary>('/users', { method: 'POST', body }),
    onSuccess: (user) => {
      setAdded(user.fullName);
      setForm((f) => ({ ...f, fullName: '', email: '', phone: '', password: '' }));
      void queryClient.invalidateQueries({ queryKey: ['users'] });
    },
  });

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  function submit(e: FormEvent) {
    e.preventDefault();
    setAdded(null);
    const parsed = inviteUserSchema.safeParse({
      fullName: form.fullName,
      email: form.email || undefined,
      phone: form.phone || undefined,
      role: form.role,
      schoolId: form.role === 'district_admin' ? null : form.schoolId,
      password: needsPassword ? form.password || undefined : undefined,
    });
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setErrors({});
    invite.mutate(parsed.data);
  }

  const inviteError = invite.error instanceof ApiError ? invite.error.message : invite.error ? 'Something went wrong. Try again.' : null;

  return (
    <>
      <PageHeader title="People" subtitle="Everyone who can sign in, and what their role lets them do." />
      {can('user.invite') && (
        <Card title="Add a person">
          <form className="stack" onSubmit={submit} noValidate>
            {inviteError && <Alert>{inviteError}</Alert>}
            {added && <Alert tone="ok">{added} can now sign in.</Alert>}
            <div className="form-grid">
              <Field label="Full name" value={form.fullName} onChange={set('fullName')} error={errors.fullName} required />
              <SelectField label="Role" value={form.role} onChange={set('role')}>
                {roleChoices.map((r) => (
                  <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                ))}
              </SelectField>
              {form.role !== 'district_admin' && (
                <SelectField label="School" value={form.schoolId} onChange={set('schoolId')}>
                  {me!.schools.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </SelectField>
              )}
              <Field label="Email" type="email" value={form.email} onChange={set('email')} error={errors.email} hint={needsPassword ? 'Used to sign in' : 'Optional'} />
              <Field label="Phone" type="tel" value={form.phone} onChange={set('phone')} error={errors.phone} hint={needsPassword ? 'Optional' : 'Sign-in codes are sent here'} />
              {needsPassword && (
                <Field label="Initial password" type="password" autoComplete="new-password" value={form.password} onChange={set('password')} error={errors.password} hint="At least 10 characters. Share it privately." />
              )}
            </div>
            <div>
              <Button type="submit" disabled={invite.isPending}>Add person</Button>
            </div>
          </form>
        </Card>
      )}
      <Card pad={false}>
        {users.isLoading ? (
          <p className="muted card-pad">Loading…</p>
        ) : (
          <DataTable
            rows={users.data ?? []}
            rowKey={(u) => u.id}
            empty="Nobody has been added yet."
            columns={[
              { header: 'Name', width: '26%', rowHeader: true, cell: (u) => u.fullName },
              { header: 'Email', width: '26%', cell: (u) => u.email ?? '—' },
              { header: 'Phone', width: '18%', cell: (u) => u.phone ?? '—' },
              {
                header: 'Role',
                width: '30%',
                cell: (u) => (
                  <div className="row" style={{ gap: 6 }}>
                    {u.roles.map((r) => (
                      <Chip key={`${r.role}:${r.schoolId}`} tone="ok">
                        {ROLE_LABELS[r.role]}
                        {me!.schools.length > 1 ? ` · ${schoolName(r.schoolId)}` : ''}
                      </Chip>
                    ))}
                  </div>
                ),
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ModuleState } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, PageHeader, SelectField } from '@sms/ui';
import { ApiError, api } from '../api';
import { useAuth } from '../auth';

/** Module entitlements per school: core modules come with the base bundle, add-ons are switched here. */
export function Modules() {
  const { me, can } = useAuth();
  const queryClient = useQueryClient();
  const [schoolId, setSchoolId] = useState(me!.schools[0]?.id ?? '');
  const modules = useQuery({ queryKey: ['modules', schoolId], queryFn: () => api<ModuleState[]>(`/schools/${schoolId}/modules`), enabled: !!schoolId });
  const mayManage = can('module.manage', schoolId);

  const toggle = useMutation({
    mutationFn: (m: ModuleState) => api<ModuleState>(`/schools/${schoolId}/modules/${m.key}`, { method: 'PUT', body: { active: !m.active } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['modules', schoolId] }),
  });

  return (
    <>
      <PageHeader title="Modules" subtitle="Core modules are included for every school. Add-ons are switched on per school." />
      {me!.schools.length > 1 && (
        <div style={{ maxWidth: 320 }}>
          <SelectField label="School" value={schoolId} onChange={(e) => setSchoolId(e.target.value)}>
            {me!.schools.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </SelectField>
        </div>
      )}
      {toggle.error && <Alert>{toggle.error instanceof ApiError ? toggle.error.message : 'Something went wrong. Try again.'}</Alert>}
      <Card pad={false}>
        {modules.isLoading ? (
          <p className="muted card-pad">Loading…</p>
        ) : (
          <DataTable
            rows={modules.data ?? []}
            rowKey={(m) => m.key}
            empty="No modules found."
            columns={[
              { header: 'Module', width: '40%', rowHeader: true, cell: (m) => m.name },
              { header: 'Type', width: '20%', cell: (m) => (m.tier === 'core' ? 'Core' : 'Add-on') },
              { header: 'Status', width: '20%', cell: (m) => <Chip tone={m.active ? 'ok' : 'neutral'}>{m.active ? 'On' : 'Not subscribed'}</Chip> },
              {
                header: 'Action',
                width: '20%',
                cell: (m) =>
                  m.tier === 'addon' && mayManage ? (
                    <Button variant={m.active ? 'danger' : 'secondary'} disabled={toggle.isPending} onClick={() => toggle.mutate(m)}>
                      {m.active ? 'Switch off' : 'Switch on'}
                    </Button>
                  ) : (
                    <span className="muted">{m.tier === 'core' ? 'Included' : '—'}</span>
                  ),
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}

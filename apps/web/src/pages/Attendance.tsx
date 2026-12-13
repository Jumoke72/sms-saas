import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { ClassAttendance } from '@sms/shared';
import { Alert, Card, DataTable, PageHeader } from '@sms/ui';
import { useAuth } from '../auth';
import { cachedGet, usePending } from '../offline';
import { errorText, useSchool } from '../school';
import { RegisterStatus, longDate } from './Dashboard';
import { Chip } from '@sms/ui';

/** Today's registers for the classes this person can see. Opens from the remembered copy when offline. */
export function Attendance() {
  const { can } = useAuth();
  const { school } = useSchool();
  const pending = usePending();
  const summary = useQuery({
    queryKey: ['attendance', school.id, 'today'],
    queryFn: () => cachedGet<{ date: string; classes: ClassAttendance[] }>(`attendance.${school.id}`, `/schools/${school.id}/attendance`),
    networkMode: 'always',
  });
  const data = summary.data?.data;
  const mayTake = can('attendance.take', school.id);

  return (
    <>
      <PageHeader
        title="Attendance"
        subtitle={data ? `${longDate(data.date)} · morning register` : undefined}
        actions={mayTake ? <Link className="btn btn-secondary" to="/attendance/scan">Scan at the gate</Link> : undefined}
      />
      {summary.data?.stale && <Alert tone="warn">You are offline. This list is the last copy saved on this device; registers you save now are sent when you reconnect.</Alert>}
      {summary.error && <Alert>{errorText(summary.error)}</Alert>}
      <Card pad={false}>
        <DataTable
          rows={data?.classes ?? []}
          rowKey={(c) => c.classId}
          empty={summary.isLoading ? 'Loading…' : 'No classes are assigned to you yet.'}
          columns={[
            { header: 'Class', width: '20%', rowHeader: true, cell: (c) => c.className },
            { header: 'Class teacher', width: '24%', cell: (c) => c.teacherNames.join(', ') || '—' },
            { header: 'Students', width: '10%', cell: (c) => c.enrolled },
            { header: 'Present', width: '10%', cell: (c) => (c.takenAt || c.present + c.late ? c.present + c.late : '—') },
            {
              header: 'Status',
              width: '20%',
              cell: (c) => (pending.some((p) => p.classId === c.classId && p.body.date === data?.date) ? <Chip tone="warn">Saved offline, not synced</Chip> : <RegisterStatus c={c} />),
            },
            {
              header: 'Register',
              width: '16%',
              cell: (c) => (c.enrolled === 0 ? <span className="muted">—</span> : <Link className="btn btn-secondary" to={`/attendance/${c.classId}`}>{mayTake ? (c.takenAt ? 'Edit' : 'Take') : 'View'}</Link>),
            },
          ]}
        />
      </Card>
    </>
  );
}

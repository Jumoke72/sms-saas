import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { MaintenanceRow, RoomRow, VisitorRow } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, Field, PageHeader, SelectField } from '@sms/ui';
import { api } from '../api';
import { errorText, useSchool } from '../school';
import { StudentPicker, fmtDate, today, useStudents } from './addons.js';

/** Hostel: rooms and beds, the visitor book, and what needs fixing. */
export function Hostel() {
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const rooms = useQuery({ queryKey: ['rooms', school.id], queryFn: () => api<RoomRow[]>(`/schools/${school.id}/hostel/rooms`) });
  const visitors = useQuery({ queryKey: ['visitors', school.id], queryFn: () => api<VisitorRow[]>(`/schools/${school.id}/hostel/visitors`) });
  const maintenance = useQuery({ queryKey: ['maintenance', school.id], queryFn: () => api<MaintenanceRow[]>(`/schools/${school.id}/hostel/maintenance`) });
  const students = useStudents(school.id);
  const refresh = (key: string) => void queryClient.invalidateQueries({ queryKey: [key, school.id] });

  const [roomForm, setRoomForm] = useState({ name: '', capacity: '4' });
  const [allocForm, setAllocForm] = useState({ studentId: '', roomId: '', fromDate: today() });
  const [visitForm, setVisitForm] = useState({ studentId: '', visitorName: '', relationship: '' });
  const [fixForm, setFixForm] = useState({ roomId: '', note: '' });

  const addRoom = useMutation({
    mutationFn: (body: unknown) => api(`/schools/${school.id}/hostel/rooms`, { method: 'POST', body }),
    onSuccess: () => {
      setRoomForm({ name: '', capacity: '4' });
      refresh('rooms');
    },
  });
  const allocate = useMutation({
    mutationFn: (body: unknown) => api(`/schools/${school.id}/hostel/allocations`, { method: 'POST', body }),
    onSuccess: () => {
      setAllocForm({ studentId: '', roomId: '', fromDate: today() });
      refresh('rooms');
    },
  });
  const logVisitor = useMutation({
    mutationFn: (body: unknown) => api(`/schools/${school.id}/hostel/visitors`, { method: 'POST', body }),
    onSuccess: () => {
      setVisitForm({ studentId: '', visitorName: '', relationship: '' });
      refresh('visitors');
    },
  });
  const addFix = useMutation({
    mutationFn: (body: unknown) => api(`/schools/${school.id}/hostel/maintenance`, { method: 'POST', body }),
    onSuccess: () => {
      setFixForm({ roomId: '', note: '' });
      refresh('maintenance');
      refresh('rooms');
    },
  });
  const resolveFix = useMutation({
    mutationFn: (id: string) => api(`/schools/${school.id}/hostel/maintenance/${id}/resolve`, { method: 'POST', body: {} }),
    onSuccess: () => {
      refresh('maintenance');
      refresh('rooms');
    },
  });

  const anyError = addRoom.error ?? allocate.error ?? logVisitor.error ?? addFix.error ?? resolveFix.error;

  return (
    <>
      <PageHeader title="Hostel" subtitle="Rooms and beds, the visitor book, and what needs fixing." />
      {anyError != null && <Alert>{errorText(anyError)}</Alert>}
      <div className="two-col">
        <Card title="Rooms">
          <DataTable<RoomRow>
            columns={[
              { header: 'Room', cell: (r) => r.name },
              { header: 'Beds', cell: (r) => <>{r.occupants.length} of {r.capacity} taken {r.openIssues > 0 && <Chip tone="warn">{r.openIssues} open issue{r.openIssues > 1 ? 's' : ''}</Chip>}</> },
              { header: 'Boarders', cell: (r) => (r.occupants.length ? r.occupants.map((o) => o.name).join(', ') : '—') },
            ]}
            rows={rooms.data ?? []}
            rowKey={(r) => r.id}
            empty="No rooms yet. Add the first one below."
          />
          <form
            className="stack"
            style={{ marginTop: 12 }}
            onSubmit={(e) => {
              e.preventDefault();
              addRoom.mutate({ name: roomForm.name, capacity: Number(roomForm.capacity) || 1 });
            }}
          >
            <div className="grid-2">
              <Field label="Room name" value={roomForm.name} onChange={(e) => setRoomForm((v) => ({ ...v, name: e.target.value }))} />
              <Field label="Beds" type="number" min={1} value={roomForm.capacity} onChange={(e) => setRoomForm((v) => ({ ...v, capacity: e.target.value }))} />
            </div>
            <Button type="submit" disabled={addRoom.isPending || !roomForm.name.trim()}>Add room</Button>
          </form>
          <form
            className="stack"
            style={{ marginTop: 16 }}
            onSubmit={(e) => {
              e.preventDefault();
              allocate.mutate(allocForm);
            }}
          >
            <StudentPicker label="Boarder" students={students} value={allocForm.studentId} onChange={(id) => setAllocForm((v) => ({ ...v, studentId: id }))} />
            <div className="grid-2">
              <SelectField label="Room" value={allocForm.roomId} onChange={(e) => setAllocForm((v) => ({ ...v, roomId: e.target.value }))}>
                <option value="">Choose…</option>
                {(rooms.data ?? []).map((r) => (
                  <option key={r.id} value={r.id} disabled={r.occupants.length >= r.capacity}>
                    {r.name} ({r.capacity - r.occupants.length} free)
                  </option>
                ))}
              </SelectField>
              <Field label="From" type="date" value={allocForm.fromDate} onChange={(e) => setAllocForm((v) => ({ ...v, fromDate: e.target.value }))} />
            </div>
            <Button type="submit" disabled={allocate.isPending || !allocForm.studentId || !allocForm.roomId}>Give bed</Button>
          </form>
        </Card>
        <div className="stack">
          <Card title="Visitor book">
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                logVisitor.mutate({ studentId: visitForm.studentId, visitorName: visitForm.visitorName, relationship: visitForm.relationship || undefined });
              }}
            >
              <StudentPicker label="Visiting" students={students} value={visitForm.studentId} onChange={(id) => setVisitForm((v) => ({ ...v, studentId: id }))} />
              <div className="grid-2">
                <Field label="Visitor" value={visitForm.visitorName} onChange={(e) => setVisitForm((v) => ({ ...v, visitorName: e.target.value }))} />
                <Field label="Relationship" value={visitForm.relationship} onChange={(e) => setVisitForm((v) => ({ ...v, relationship: e.target.value }))} />
              </div>
              <Button type="submit" disabled={logVisitor.isPending || !visitForm.studentId || visitForm.visitorName.trim().length < 2}>Sign in visitor</Button>
            </form>
            <DataTable<VisitorRow>
              columns={[
                { header: 'When', cell: (v) => fmtDate(v.at) },
                { header: 'Visitor', cell: (v) => <>{v.visitorName}{v.relationship ? <span className="muted"> ({v.relationship})</span> : null}</> },
                { header: 'Student', cell: (v) => v.studentName },
              ]}
              rows={visitors.data ?? []}
              rowKey={(v) => v.id}
              empty="No visitors signed in yet."
            />
          </Card>
          <Card title="Maintenance">
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                addFix.mutate(fixForm);
              }}
            >
              <div className="grid-2">
                <SelectField label="Room" value={fixForm.roomId} onChange={(e) => setFixForm((v) => ({ ...v, roomId: e.target.value }))}>
                  <option value="">Choose…</option>
                  {(rooms.data ?? []).map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </SelectField>
                <Field label="What needs fixing" value={fixForm.note} onChange={(e) => setFixForm((v) => ({ ...v, note: e.target.value }))} />
              </div>
              <Button type="submit" disabled={addFix.isPending || !fixForm.roomId || fixForm.note.trim().length < 3}>Report</Button>
            </form>
            <DataTable<MaintenanceRow>
              columns={[
                { header: 'Room', cell: (m) => m.roomName },
                { header: 'Issue', cell: (m) => m.note },
                {
                  header: 'Status',
                  cell: (m) =>
                    m.status === 'open' ? (
                      <Button variant="quiet" disabled={resolveFix.isPending} onClick={() => resolveFix.mutate(m.id)}>Mark done</Button>
                    ) : (
                      <Chip tone="ok">Done</Chip>
                    ),
                },
              ]}
              rows={maintenance.data ?? []}
              rowKey={(m) => m.id}
              empty="Nothing reported."
            />
          </Card>
        </div>
      </div>
    </>
  );
}

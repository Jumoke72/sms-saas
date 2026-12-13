import { useQuery } from '@tanstack/react-query';
import type { Page, StudentRow } from '@sms/shared';
import { SelectField } from '@sms/ui';
import { api } from '../api';

/** The add-on pages all pick a student somewhere; one list and one field serve them all. */
export function useStudents(schoolId: string) {
  const students = useQuery({
    queryKey: ['students', schoolId, 'picker'],
    queryFn: () => api<Page<StudentRow>>(`/schools/${schoolId}/students?pageSize=200`),
  });
  return students.data?.items.filter((s) => s.status === 'enrolled') ?? [];
}

export function StudentPicker({
  label,
  students,
  value,
  onChange,
  error,
}: {
  label: string;
  students: StudentRow[];
  value: string;
  onChange: (id: string) => void;
  error?: string;
}) {
  return (
    <SelectField label={label} value={value} onChange={(e) => onChange(e.target.value)} error={error}>
      <option value="">Choose…</option>
      {students.map((s) => (
        <option key={s.id} value={s.id}>
          {s.lastName} {s.firstName} ({s.admissionNo}){s.className ? ` — ${s.className}` : ''}
        </option>
      ))}
    </SelectField>
  );
}

export const fmtDate = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const today = (): string => new Date().toISOString().slice(0, 10);
export const inDays = (n: number): string => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

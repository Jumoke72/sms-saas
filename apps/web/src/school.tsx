import { createContext, useContext, useState, type ReactNode } from 'react';
import type { SchoolSummary } from '@sms/shared';
import { ApiError } from './api';
import { useAuth } from './auth';

/** The school the signed-in person is working in. A group administrator can switch; everyone else has one. */
const SchoolContext = createContext<{ school: SchoolSummary; setSchoolId: (id: string) => void } | null>(null);
const KEY = 'sms.school';

export function SchoolProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const [id, setId] = useState(() => localStorage.getItem(KEY));
  const school = me!.schools.find((s) => s.id === id) ?? me!.schools[0];
  if (!school) return <p className="card-pad muted">Your account is not linked to a school yet. Ask your administrator.</p>;
  const setSchoolId = (next: string) => {
    localStorage.setItem(KEY, next);
    setId(next);
  };
  return <SchoolContext.Provider value={{ school, setSchoolId }}>{children}</SchoolContext.Provider>;
}

export function useSchool() {
  const value = useContext(SchoolContext);
  if (!value) throw new Error('useSchool must be used inside SchoolProvider');
  return value;
}

export const errorText = (err: unknown): string => (err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
export const fieldErrors = (err: unknown): Record<string, string> =>
  err instanceof ApiError ? Object.fromEntries(err.fields.map((f) => [f.field.split('.').pop()!, f.message])) : {};

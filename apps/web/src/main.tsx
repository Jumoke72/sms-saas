import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import '@sms/ui/styles.css';
import { AuthProvider, useAuth } from './auth';
import { SchoolProvider } from './school';
import { Shell } from './Shell';
import { Account } from './pages/Account';
import { Attendance } from './pages/Attendance';
import { Dashboard } from './pages/Dashboard';
import { ImportStudents } from './pages/ImportStudents';
import { Modules } from './pages/Modules';
import { Library } from './pages/Library';
import { Transport } from './pages/Transport';
import { Hostel } from './pages/Hostel';
import { Assignments } from './pages/Assignments';
import { Schools } from './pages/Schools';
import { People } from './pages/People';
import { Register } from './pages/Register';
import { Scan } from './pages/Scan';
import { Timetable } from './pages/Timetable';
import { Exams } from './pages/Exams';
import { ExamDetail } from './pages/ExamDetail';
import { Finance } from './pages/Finance';
import { MyPayslips } from './pages/MyPayslips';
import { Payroll } from './pages/Payroll';
import { Setup } from './pages/Setup';
import { SignIn } from './pages/SignIn';
import { SignUp } from './pages/SignUp';
import { Staff } from './pages/Staff';
import { StudentProfilePage } from './pages/StudentProfile';
import { Students } from './pages/Students';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 15_000 } } });

function Protected() {
  const { me, loading } = useAuth();
  if (loading) return <p className="card-pad muted">Loading…</p>;
  if (!me) return <Navigate to="/sign-in" replace />;
  return (
    <SchoolProvider>
      <Shell />
    </SchoolProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/sign-in" element={<SignIn />} />
            <Route path="/sign-up" element={<SignUp />} />
            <Route element={<Protected />}>
              <Route index element={<Dashboard />} />
              <Route path="students" element={<Students />} />
              <Route path="students/import" element={<ImportStudents />} />
              <Route path="students/:id" element={<StudentProfilePage />} />
              <Route path="attendance" element={<Attendance />} />
              <Route path="attendance/scan" element={<Scan />} />
              <Route path="timetable" element={<Timetable />} />
              <Route path="exams" element={<Exams />} />
              <Route path="exams/:id" element={<ExamDetail />} />
              <Route path="finance" element={<Finance />} />
              <Route path="payroll" element={<Payroll />} />
              <Route path="my-payslips" element={<MyPayslips />} />
              <Route path="attendance/:classId" element={<Register />} />
              <Route path="staff" element={<Staff />} />
              <Route path="setup" element={<Setup />} />
              <Route path="library" element={<Library />} />
              <Route path="transport" element={<Transport />} />
              <Route path="hostel" element={<Hostel />} />
              <Route path="assignments" element={<Assignments />} />
              <Route path="schools" element={<Schools />} />
              <Route path="people" element={<People />} />
              <Route path="modules" element={<Modules />} />
              <Route path="account" element={<Account />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
);

// The service worker caches the app shell so the installed app opens offline. Development builds skip it.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js'));
}

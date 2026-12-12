import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import '@sms/ui/styles.css';
import { AuthProvider, useAuth } from './auth';
import { Shell } from './Shell';
import { Account } from './pages/Account';
import { Dashboard } from './pages/Dashboard';
import { Modules } from './pages/Modules';
import { People } from './pages/People';
import { SignIn } from './pages/SignIn';
import { SignUp } from './pages/SignUp';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 30_000 } } });

function Protected() {
  const { me, loading } = useAuth();
  if (loading) return <p className="card-pad muted">Loading…</p>;
  if (!me) return <Navigate to="/sign-in" replace />;
  return <Shell />;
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

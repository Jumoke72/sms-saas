import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { TokenResponse } from '@sms/shared';
import { Alert, Button, Field } from '@sms/ui';
import { ApiError, api, rememberSlug, tenantSlug } from '../api';
import { useAuth } from '../auth';

type Mode = 'guardian' | 'staff';

/** Prototype screen 6. Guardians and students use a one-time code; staff use a password and, if switched on, a second step. */
export function SignIn() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const fromHost = tenantSlug();
  const [slug, setSlug] = useState(fromHost ?? '');
  const [mode, setMode] = useState<Mode>('guardian');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [needsTotp, setNeedsTotp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>) {
    if (!slug.trim()) return setError('Enter your school’s address first');
    rememberSlug(slug);
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'totp_required') setNeedsTotp(true);
      else setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const finish = async (tokens: TokenResponse) => {
    await signIn(tokens);
    navigate('/');
  };

  const sendCode = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await api<{ sent: true; devCode?: string }>('/auth/otp/request', { method: 'POST', body: { phone }, auth: false });
      setCodeSent(true);
      setDevCode(res.devCode ?? null);
    });
  };

  const verifyCode = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => finish(await api<TokenResponse>('/auth/otp/verify', { method: 'POST', body: { phone, code }, auth: false })));
  };

  const staffLogin = (e: FormEvent) => {
    e.preventDefault();
    void run(async () =>
      finish(await api<TokenResponse>('/auth/login', { method: 'POST', body: { identifier, password, totp: totp || undefined }, auth: false })),
    );
  };

  return (
    <div className="auth-page">
      <div className="auth-col">
        <div>
          <h1>Sign in</h1>
          <p className="muted" style={{ marginTop: 8, fontSize: 15 }}>See attendance, results and fees for your school.</p>
        </div>

        {!fromHost && (
          <Field label="School address" hint="The short name your school signed up with, for example greenfield" value={slug} onChange={(e) => setSlug(e.target.value)} autoCapitalize="none" />
        )}

        <div className="tabs" role="tablist" aria-label="Who is signing in">
          <button role="tab" type="button" aria-selected={mode === 'guardian'} onClick={() => { setMode('guardian'); setError(null); }}>Parent or student</button>
          <button role="tab" type="button" aria-selected={mode === 'staff'} onClick={() => { setMode('staff'); setError(null); }}>Staff</button>
        </div>

        {error && <Alert>{error}</Alert>}

        {mode === 'guardian' && !codeSent && (
          <form className="stack" onSubmit={sendCode}>
            <Field label="Phone number" type="tel" inputMode="tel" placeholder="0803 000 0000" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} required />
            <Button type="submit" large disabled={busy}>Send me a code</Button>
            <p className="muted">We send a 6-digit code to the number the school has on record.</p>
          </form>
        )}

        {mode === 'guardian' && codeSent && (
          <form className="stack" onSubmit={verifyCode}>
            {devCode && <Alert tone="warn">Development only: your code is {devCode}</Alert>}
            <Field label={`Code sent to ${phone}`} inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="000000" value={code} onChange={(e) => setCode(e.target.value)} required />
            <Button type="submit" large disabled={busy}>Verify and sign in</Button>
            <button type="button" className="btn-link" onClick={() => { setCodeSent(false); setCode(''); }}>Change number</button>
          </form>
        )}

        {mode === 'staff' && (
          <form className="stack" onSubmit={staffLogin}>
            <Field label="Email or phone" autoComplete="username" value={identifier} onChange={(e) => setIdentifier(e.target.value)} required />
            <Field label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            {needsTotp && (
              <Field label="Authenticator code" hint="The 6-digit code from your authenticator app" inputMode="numeric" maxLength={6} value={totp} onChange={(e) => setTotp(e.target.value)} required autoFocus />
            )}
            <Button type="submit" large disabled={busy}>Sign in</Button>
          </form>
        )}

        <p className="muted" style={{ paddingTop: 16, borderTop: '1px solid var(--line)' }}>
          Setting up a new school? <Link to="/sign-up">Create a school account</Link>
        </p>
      </div>
    </div>
  );
}

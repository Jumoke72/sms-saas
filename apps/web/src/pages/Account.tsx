import { useState, type FormEvent } from 'react';
import { Alert, Button, Card, Field, PageHeader } from '@sms/ui';
import { ApiError, api } from '../api';
import { useAuth } from '../auth';

/** Lets staff switch on the second sign-in step (an authenticator app code). */
export function Account() {
  const { me } = useAuth();
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [enabled, setEnabled] = useState(me!.user.totpEnabled);
  const [error, setError] = useState<string | null>(null);

  const guard = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
    }
  };

  const start = () => guard(async () => setSetup(await api('/auth/totp/setup', { method: 'POST' })));
  const confirm = (e: FormEvent) => {
    e.preventDefault();
    void guard(async () => {
      await api('/auth/totp/enable', { method: 'POST', body: { code } });
      setEnabled(true);
      setSetup(null);
    });
  };

  return (
    <>
      <PageHeader title="Account security" subtitle={`${me!.user.fullName} · ${me!.user.email ?? me!.user.phone ?? ''}`} />
      <div style={{ maxWidth: 560 }}>
        <Card title="Second sign-in step">
          <div className="stack">
            {error && <Alert>{error}</Alert>}
            {enabled && <Alert tone="ok">On. You are asked for a code from your authenticator app each time you sign in.</Alert>}
            {!enabled && !setup && (
              <>
                <p className="muted">Protect your account with a 6-digit code from an authenticator app, in addition to your password.</p>
                <div>
                  <Button onClick={start}>Set up</Button>
                </div>
              </>
            )}
            {!enabled && setup && (
              <form className="stack" onSubmit={confirm}>
                <p>Add this key to your authenticator app, then enter the code it shows.</p>
                <code style={{ padding: 12, background: 'var(--ground)', borderRadius: 8, wordBreak: 'break-all' }}>{setup.secret}</code>
                <Field label="Code from the app" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} required />
                <div>
                  <Button type="submit">Switch on</Button>
                </div>
              </form>
            )}
          </div>
        </Card>
      </div>
    </>
  );
}

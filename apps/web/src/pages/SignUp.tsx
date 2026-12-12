import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { signupSchema, type TokenResponse } from '@sms/shared';
import { Alert, Button, Field, SelectField } from '@sms/ui';
import { ApiError, api, rememberSlug } from '../api';
import { useAuth } from '../auth';

/** Self-serve sign-up for a standalone school or a group of schools. */
export function SignUp() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ schoolName: '', slug: '', kind: 'school', adminName: '', adminEmail: '', adminPhone: '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const parsed = signupSchema.safeParse({ ...form, adminPhone: form.adminPhone || undefined });
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const res = await api<{ tokens: TokenResponse }>('/signup', { method: 'POST', body: parsed.data, auth: false });
      rememberSlug(parsed.data.slug);
      await signIn(res.tokens);
      navigate('/');
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        setErrors(Object.fromEntries(err.fields.map((f) => [f.field, f.message])));
      } else setError('Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="auth-col" style={{ maxWidth: 560 }} onSubmit={submit} noValidate>
        <div>
          <h1>Create a school account</h1>
          <p className="muted" style={{ marginTop: 8, fontSize: 15 }}>You become the first administrator and can add staff afterwards.</p>
        </div>
        {error && <Alert>{error}</Alert>}
        <SelectField label="Account type" value={form.kind} onChange={set('kind')} hint="A group can hold several schools under one account">
          <option value="school">One school</option>
          <option value="group">District or group of schools</option>
        </SelectField>
        <Field label={form.kind === 'group' ? 'Name of the first school' : 'School name'} value={form.schoolName} onChange={set('schoolName')} error={errors.schoolName} required />
        <Field label="School address" hint="Lowercase letters, numbers and hyphens. People use it to sign in." value={form.slug} onChange={set('slug')} error={errors.slug} autoCapitalize="none" required />
        <div className="form-grid">
          <Field label="Your name" autoComplete="name" value={form.adminName} onChange={set('adminName')} error={errors.adminName} required />
          <Field label="Your email" type="email" autoComplete="email" value={form.adminEmail} onChange={set('adminEmail')} error={errors.adminEmail} required />
          <Field label="Your phone (optional)" type="tel" autoComplete="tel" value={form.adminPhone} onChange={set('adminPhone')} error={errors.adminPhone} />
          <Field label="Password" type="password" autoComplete="new-password" hint="At least 10 characters" value={form.password} onChange={set('password')} error={errors.password} required />
        </div>
        <Button type="submit" large disabled={busy}>Create account</Button>
        <p className="muted">Already set up? <Link to="/sign-in">Sign in</Link></p>
      </form>
    </div>
  );
}

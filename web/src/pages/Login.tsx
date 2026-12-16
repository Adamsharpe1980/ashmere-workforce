import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { post } from '../api';
import { useApp } from '../app-context';
import { BRAND } from '../brand';
import { ErrorBox } from '../components/ui';
import { TestBanner } from '../components/Layout';

export function Login() {
  const { meta, refreshMe } = useApp();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [params] = useSearchParams();
  const nav = useNavigate();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await post('/auth/login', { email, password });
      await refreshMe();
      nav(params.get('next') || '/', { replace: true });
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  return (
    <>
      <TestBanner />
      <div className="login">
        <div className="login-photo" style={{ backgroundImage: `url(${BRAND.welcomePhoto})` }}>
          <div><h1>Ashmere Workforce</h1><p>Rotas, cover, shift swaps and employee records for Sutton Lodge, Sutton Court and Sutton Manor.</p></div>
        </div>
        <form className="login-form" onSubmit={submit}>
          <img src={BRAND.logo} alt="Ashmere" />
          <h1>Sign in</h1>
          <ErrorBox error={error} />
          <label className="field">Email<input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
          <label className="field">Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
          <button type="submit" className="btn primary sbig" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          <p className="small">New to the app? <Link to="/activate">Set up your sign-in</Link> with the code HR gave you.</p>
          {meta?.testAccounts && (
            <div className="card" style={{ marginTop: 8 }}>
              <h3>Fictional test accounts</h3>
              <p className="small muted">Test environment only. Every account is a separate, invented person. The test password for all of them is <code>{meta.testPasswordHint}</code>. Choose an account to fill in its email.</p>
              <div className="accounts">
                {meta.testAccounts.map((a) => (
                  <button type="button" key={a.email} onClick={() => setEmail(a.email)}><strong style={{ minWidth: 180 }}>{a.display_name}</strong><span className="muted">{a.roles}</span></button>
                ))}
              </div>
            </div>
          )}
        </form>
      </div>
    </>
  );
}

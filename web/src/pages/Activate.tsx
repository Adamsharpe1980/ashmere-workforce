import { useState } from 'react';
import { Link } from 'react-router-dom';
import { post } from '../api';
import { BRAND } from '../brand';
import { ErrorBox } from '../components/ui';
import { TestBanner } from '../components/Layout';

/** First sign-in: the person sets their own password with the one-time code HR gave them. */
export function Activate() {
  const [f, setF] = useState({ email: '', code: '', password: '', again: '' });
  const [err, setErr] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (f.password !== f.again) { setErr({ message: 'The two passwords do not match.' }); return; }
    setBusy(true);
    try { await post('/auth/activate', { email: f.email, code: f.code, password: f.password }); setDone(true); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <>
      <TestBanner />
      <div className="login">
        <div className="login-photo" style={{ backgroundImage: `url(${BRAND.welcomePhoto})` }}><div><h1>Welcome to Ashmere Workforce</h1><p>Set up your own sign-in for the Staff App.</p></div></div>
        {done ? (
          <div className="login-form"><img src={BRAND.logo} alt="Ashmere" /><h1>You're all set</h1><p>Your password has been saved. Sign in with your email and the password you just chose.</p><Link className="btn primary sbig" to="/login">Go to sign in</Link></div>
        ) : (
          <form className="login-form" onSubmit={submit}>
            <img src={BRAND.logo} alt="Ashmere" />
            <h1>Set up your sign-in</h1>
            <p className="small muted">Use the setup code HR gave you. It works once and expires after 7 days.</p>
            <ErrorBox error={err} />
            <label className="field">Work email<input type="email" autoComplete="username" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required /></label>
            <label className="field">Setup code<input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="ABCD-EFGH" autoComplete="one-time-code" required /></label>
            <label className="field">Choose a password<span className="hint">At least 10 characters. Not your email address.</span><input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></label>
            <label className="field">Type it again<input type="password" autoComplete="new-password" value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} required /></label>
            <button type="submit" className="btn primary sbig" disabled={busy}>{busy ? 'Saving…' : 'Save my password'}</button>
            <Link to="/login" className="small">Back to sign in</Link>
          </form>
        )}
      </div>
    </>
  );
}

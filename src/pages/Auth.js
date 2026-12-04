import { useState, useEffect, useRef } from 'react';
import { html } from '../lib/html.js';
import { useAuth } from '../auth/AuthContext.js';
import { apiFetch } from '../api/client.js';
import { Ic } from '../components/Icon.js';

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;

export function AuthPage({ mode, go }) {
  const { signInWithGoogle } = useAuth();
  const [err, setErr] = useState('');
  const slot = useRef(null);
  const up = mode === 'signup';

  useEffect(() => {
    let cancelled = false;
    setErr('');
    if (!CLIENT_ID) { setErr('Google sign-in is not configured. Add VITE_GOOGLE_CLIENT_ID to your .env file and restart.'); return undefined; }
    const init = async () => {
      try {
        const n = await apiFetch('/auth/nonce');
        const g = window.google.accounts.id;
        g.initialize({ client_id: CLIENT_ID, nonce: n.nonce, callback: (r) => { signInWithGoogle(r.credential).catch((e) => { setErr(e.message); void init(); }); } });
        if (slot.current) { slot.current.innerHTML = ''; g.renderButton(slot.current, { theme: 'outline', size: 'large', shape: 'pill', width: 300, text: up ? 'signup_with' : 'signin_with' }); }
      } catch (e) { if (!cancelled) setErr(e.message); }
    };
    if (window.google && window.google.accounts) { void init(); return undefined; }
    let s = document.getElementById('gsi');
    if (!s) { s = document.createElement('script'); s.id = 'gsi'; s.src = 'https://accounts.google.com/gsi/client'; s.async = true; document.head.appendChild(s); }
    const fail = () => { if (!cancelled) setErr('Could not load Google sign-in. Check your connection.'); };
    const onLoad = () => { init(); };
    s.addEventListener('load', onLoad);
    s.addEventListener('error', fail);
    return () => { cancelled = true; s.removeEventListener('load', onLoad); s.removeEventListener('error', fail); };
  }, [up, signInWithGoogle]);

  return html`<div class="au">
    <div class="aul">
      <div class="logo" style=${{ cursor: 'pointer', padding: 0 }} onClick=${() => go('landing')}><i><${Ic} n="trend"/></i>Career Agent</div>
      <div><h2>Pick up where your career left off.</h2><p>One profile for your CV, jobs, projects and inbox.</p>
        <ul class="aul-l">${['ATS-ready CVs tailored to each job', 'Job matches with a clear skill gap', 'Nothing published or sent without your approval'].map((t) => html`<li key=${t}><${Ic} n="check"/>${t}</li>`)}</ul></div>
      <small style=${{ color: '#7f8ea3', padding: 0 }}>Career Agent</small>
    </div>
    <div class="aur"><div class="card auc">
      <div class="tabs"><button class=${!up ? 'on' : ''} onClick=${() => go('signin')}>Sign in</button><button class=${up ? 'on' : ''} onClick=${() => go('signup')}>Create account</button></div>
      <h1 style=${{ fontSize: 26 }}>${up ? 'Create your account' : 'Welcome back'}</h1>
      <p class="mu" style=${{ marginTop: 8 }}>${up ? 'Join with your Google account. It takes a few seconds.' : 'Sign in with your Google account to open your dashboard.'}</p>
      <div class="gis" ref=${slot}></div>
      ${err && html`<p class="er" role="alert">${err}</p>`}
      <p class="mu sm" style=${{ marginTop: 18 }}>We only receive your name, email address and profile picture. We never see your Google password.</p>
      <button class="lk" onClick=${() => go('landing')}>Back to home</button>
    </div></div></div>`;
}

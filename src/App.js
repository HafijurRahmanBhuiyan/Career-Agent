import { useState, useEffect } from 'react';
import { html } from './lib/html.js';
import { AuthProvider, useAuth } from './auth/AuthContext.js';
import { Landing } from './pages/Landing.js';
import { AuthPage } from './pages/Auth.js';
import { Shell } from './pages/Shell.js';

const PUBLIC = ['landing', 'signin', 'signup'];
const go = (p) => { location.hash = p; };

function Router() {
  const { user, loading, signOut } = useAuth();
  const [pg, setPg] = useState(() => location.hash.slice(1));
  useEffect(() => {
    const h = () => { setPg(location.hash.slice(1)); window.scrollTo(0, 0); };
    addEventListener('hashchange', h);
    return () => removeEventListener('hashchange', h);
  }, []);
  useEffect(() => { if (user && (!pg || PUBLIC.includes(pg))) location.replace('#dashboard'); }, [user, pg]);

  if (loading) {
    return html`<div class="lp"><div class="wrap"><div class="lp-hero"><div class="wrap"><p class="mu" style=${{ textAlign: 'center', padding: '48px 0', margin: 0 }}>Loading…</p></div></div></div></div>`;
  }

  if (!user) {
    const p = PUBLIC.includes(pg) ? pg : 'landing';
    return p === 'landing' ? html`<${Landing} go=${go}/>` : html`<${AuthPage} mode=${p} go=${go}/>`;
  }
  const page = !pg || PUBLIC.includes(pg) ? 'dashboard' : pg;
  return html`<${Shell} key=${user.email} user=${user} signOut=${() => { signOut(); go('landing'); }} pg=${page} go=${go}/>`;
}

export default function App() {
  return html`<${AuthProvider}><${Router}/><//>`;
}

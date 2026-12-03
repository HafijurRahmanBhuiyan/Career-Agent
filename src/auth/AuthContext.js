import { createContext, useContext, useState, useCallback } from 'react';
import { html } from '../lib/html.js';

const KEY = 'career-agent:user';
const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);

// Reads the payload of a Google ID token (a JWT). This only DECODES it.
// Verifying the signature must happen on the backend (see README, "Security").
function decodeJwt(token) {
  const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  const json = decodeURIComponent(
    atob(b64).split('').map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join('')
  );
  return JSON.parse(json);
}

const read = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
const save = (u) => { try { localStorage.setItem(KEY, JSON.stringify(u)); } catch { /* storage unavailable */ } };

export function AuthProvider({ children }) {
  const [user, setUser] = useState(read);

  const signInWithGoogle = useCallback((credential) => {
    const c = decodeJwt(credential);
    if (!c.email || !c.email_verified) throw new Error('Your Google email address is not verified.');
    const u = { email: c.email.toLowerCase(), name: c.name || c.email.split('@')[0], picture: c.picture || '' };
    save(u);
    setUser(u);
  }, []);

  // Used only by the hosted preview, where Google's script cannot load.
  const signInPreview = useCallback((email) => {
    const e = email.trim().toLowerCase();
    if (!/^[^\s@]+@gmail\.com$/.test(e)) throw new Error('Enter a valid Gmail address, for example name@gmail.com.');
    const u = { email: e, name: e.split('@')[0], picture: '' };
    save(u);
    setUser(u);
  }, []);

  const signOut = useCallback(() => {
    try { localStorage.removeItem(KEY); } catch { /* ignore */ }
    setUser(null);
  }, []);

  return html`<${Ctx.Provider} value=${{ user, signInWithGoogle, signInPreview, signOut }}>${children}<//>`;
}

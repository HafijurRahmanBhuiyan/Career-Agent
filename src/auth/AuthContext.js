import { createContext, useContext, useState, useCallback, useEffect } from 'react';
import { html } from '../lib/html.js';
import { apiFetch, setCsrfToken, setUnauthorizedHandler } from '../api/client.js';
import { endSession, loadSession } from '../api/session.js';

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);

function toSessionUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    picture: user.pictureUrl || '',
    role: user.role,
  };
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    try {
      localStorage.removeItem('career-agent:user');
    } catch {
      // Ignore unavailable browser storage.
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setCsrfToken(null);
      setUser(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadSession()
      .then((sessionUser) => {
        if (cancelled) return;
        setUser(sessionUser ? toSessionUser(sessionUser) : null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const signInWithGoogle = useCallback(async (credential) => {
    const body = await apiFetch('/auth/google', { method: 'POST', body: { credential } });
    const { user, csrfToken } = body;
    setCsrfToken(csrfToken);
    setUser(toSessionUser(user));
  }, []);

  const signOut = useCallback(async () => {
    try {
      await endSession();
    } catch {
      // Ignore sign-out failures; the in-memory session state is cleared regardless.
    }
    setCsrfToken(null);
    setUser(null);
  }, []);

  return html`<${Ctx.Provider} value=${{ user, loading, signInWithGoogle, signOut }}>${children}<//>`;
}

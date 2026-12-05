import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from './client.js';
import { fromApi } from './profile.js';
import { createProfileSync } from './profileSync.js';

export function useProfile(email, notify) {
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const [data, setData] = useState(() => fromApi({ profile: {}, version: 0 }));
  const [status, setStatus] = useState('loading');
  const dataRef = useRef(data);
  const syncRef = useRef(null);

  if (syncRef.current === null) {
    syncRef.current = createProfileSync({
      email,
      api: {
        get: () => apiFetch('/profile'),
        put: (body, options) =>
          apiFetch('/profile', {
            method: 'PUT',
            body,
            keepalive: options?.keepalive === true,
          }),
      },
      notify: (message) => notifyRef.current?.(message),
      onData: (next) => {
        dataRef.current = next;
        setData(next);
      },
      onStatus: setStatus,
    });
  }

  useEffect(() => {
    const sync = syncRef.current;
    sync.activate();
    void sync.load();

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') void sync.flush();
    };
    const onPageHide = () => {
      void sync.flush();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      sync.dispose();
    };
  }, []);

  const set = useCallback((key, value) => {
    const next = { ...dataRef.current, [key]: value };
    dataRef.current = next;
    setData(next);
    syncRef.current.update(next);
  }, []);

  const flush = useCallback(() => syncRef.current.flush(), []);

  return { data, set, status, flush };
}

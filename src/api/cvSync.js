import { friendlyField } from './profileSync.js';
import { cvFromApi, cvToApi } from './cv.js';

export const CV_DEBOUNCE_MS = 1500;
export const CV_MAX_KEEPALIVE_BYTES = 60 * 1024;
const timersDefault = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (id) => clearTimeout(id),
};

export async function flushBeforeAction(sync, action, notify, message) {
  if (!(await sync.flush())) {
    notify(message);
    return false;
  }
  await action();
  return true;
}

export function installCvFlushListeners(sync, documentRef = document, windowRef = window) {
  const flushHidden = () => {
    if (documentRef.visibilityState === 'hidden') void sync.flush({ keepalive: true });
  };
  const flushPageHide = () => { void sync.flush({ keepalive: true }); };
  documentRef.addEventListener('visibilitychange', flushHidden);
  windowRef.addEventListener('pagehide', flushPageHide);
  return () => {
    documentRef.removeEventListener('visibilitychange', flushHidden);
    windowRef.removeEventListener('pagehide', flushPageHide);
  };
}

export function flushAndDispose(sync) {
  return Promise.resolve(sync.flush()).finally(() => sync.dispose());
}

export function friendlyCvField(path) {
  const field = path.replace(/^content\./, '');
  const direct = {
    title: 'CV title',
    targetJob: 'Target job',
    hiddenSections: 'Sections shown',
    background: 'Background',
  };
  return direct[field] || friendlyField(field);
}

export function createCvSync({
  api,
  id,
  timers = timersDefault,
  notify = () => {},
  onData = () => {},
  onStatus = () => {},
}) {
  let data = null;
  let loaded = false;
  let version = 1;
  let disposed = false;
  let timer = null;
  let inFlight = null;
  let queued = false;
  let loadPromise = null;
  let saved = '';
  let reminder = null;
  let reminderAt = -Infinity;
  let failure = 0;
  let notifiedFailure = false;

  const now = () => (typeof timers.now === 'function' ? timers.now() : Date.now());
  const signature = (value) => JSON.stringify(cvToApi(value, 0));

  function clearTimer() {
    if (timer !== null) {
      timers.clearTimeout(timer);
      timer = null;
    }
  }

  function schedule(delay) {
    if (disposed || !loaded) return;
    clearTimer();
    timer = timers.setTimeout(() => {
      timer = null;
      void save();
    }, delay);
  }

  async function load() {
    if (loaded) return data;
    if (loadPromise !== null) return loadPromise;
    onStatus('loading');
    loadPromise = (async () => {
      try {
        const response = await api.get(id);
        data = cvFromApi(response);
        version = data.version;
        saved = signature(data);
        loaded = true;
        failure = 0;
        notifiedFailure = false;
        onData(data);
        onStatus('ready');
        return data;
      } catch {
        onStatus('error');
        notify('Could not load this CV. Reload the page to try again.');
        return null;
      }
    })().finally(() => {
      loadPromise = null;
    });
    return loadPromise;
  }

  function update(next) {
    data = next;
    onData(data);
    if (loaded && signature(data) !== saved) schedule(CV_DEBOUNCE_MS);
  }

  function accept(response) {
    data = cvFromApi(response);
    version = data.version;
    saved = signature(data);
    loaded = true;
    failure = 0;
    notifiedFailure = false;
    reminder = null;
    reminderAt = -Infinity;
    onData(data);
  }

  async function reloadConflict() {
    try {
      data = cvFromApi(await api.get(id));
      version = data.version;
      saved = signature(data);
      queued = false;
      clearTimer();
      onData(data);
      notify('This CV changed elsewhere. Loaded the latest version.');
    } catch {
      notify('Could not reload this CV after a conflict.');
    }
  }

  async function save({ keepalive = false } = {}) {
    if (disposed || !loaded || !data) return false;
    if (inFlight !== null) {
      queued = true;
      return inFlight;
    }
    if (signature(data) === saved) return true;

    const snapshot = data;
    const sentVersion = version;
    inFlight = (async () => {
      try {
        const result = await api.replace(id, cvToApi(snapshot, sentVersion), { keepalive });
        version = result?.version ?? sentVersion + 1;
        saved = signature(snapshot);
        failure = 0;
        notifiedFailure = false;
        reminder = null;
        reminderAt = -Infinity;
        if (queued || signature(data) !== saved) {
          queued = false;
          schedule(0);
        }
        return true;
      } catch (error) {
        if (error?.statusCode === 409) {
          await reloadConflict();
          return false;
        }
        if (error?.statusCode === 400 && error?.code === 'VALIDATION_ERROR') {
          const detail = error.details?.[0];
          const path = typeof detail?.field === 'string' ? detail.field : '';
          const field = friendlyCvField(path);
          const message = typeof detail?.message === 'string' ? detail.message : 'is invalid';
          const notice = `Could not save: ${field}: ${message}`;
          const time = now();
          if (notice !== reminder || time - reminderAt >= 30_000) {
            reminder = notice;
            reminderAt = time;
            notify(notice);
          }
          return false;
        }
        if (!error?.statusCode || error.statusCode >= 500) {
          failure += 1;
          if (!notifiedFailure) {
            notify('Could not save this CV. Retrying…');
            notifiedFailure = true;
          }
          schedule(Math.min(30_000, 1000 * 2 ** Math.max(0, failure - 1)));
          return false;
        }
        notify('Could not save your CV.');
        return false;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  async function flush({ keepalive = false } = {}) {
    clearTimer();
    if (!loaded || !data) return false;
    if (inFlight !== null) {
      const previousSaveSucceeded = await inFlight;
      clearTimer();
      if (!previousSaveSucceeded) return false;
    }
    if (signature(data) === saved) return true;
    const json = JSON.stringify(cvToApi(data, version));
    const keepaliveAllowed =
      keepalive && new TextEncoder().encode(json).byteLength < CV_MAX_KEEPALIVE_BYTES;
    return save({ keepalive: keepaliveAllowed });
  }

  function dispose() {
    disposed = true;
    clearTimer();
  }

  function activate() {
    disposed = false;
  }

  return {
    load,
    update,
    accept,
    flush,
    dispose,
    activate,
    getData: () => data,
    getVersion: () => version,
  };
}

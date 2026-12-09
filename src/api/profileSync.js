// Framework-free profile synchronisation: debounced, serialized saves with
// optimistic concurrency, legacy import, retry and page-hide flush support.

import { D } from '../lib/constants.js';
import { fromApi, toApi } from './profile.js';

export const PROFILE_DEBOUNCE_MS = 1500;
export const PROFILE_MAX_KEEPALIVE_BYTES = 60 * 1024;
const PROFILE_VALIDATION_REMINDER_MS = 30_000;
export const PROFILE_NOTICES = {
  loadFailed: 'Could not load your profile. Reload the page to try again.',
  importRejected: 'The profile saved in this browser could not be imported. It was left in this browser.',
  importFailed: 'The profile saved in this browser could not be imported yet.',
  saveRetry: 'Could not save your profile. Retrying…',
  saveFailed: 'Could not save your profile.',
  conflict: 'Your profile was updated elsewhere. Loaded the latest version.',
  reloadFailed: 'Could not reload your profile. Reload the page to try again.',
};

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const defaultTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (id) => clearTimeout(id),
};

function signature(data) {
  return JSON.stringify(toApi(data, 0));
}

function normalizeLegacy(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const hide = {};
  if (source.hide && typeof source.hide === 'object') {
    for (const key of Object.keys(D.hide)) {
      if (source.hide[key] === true) hide[key] = true;
    }
  }
  const pick = (key, fallback) => (source[key] === undefined ? fallback : source[key]);
  return {
    ...D,
    bg: pick('bg', D.bg),
    name: pick('name', D.name),
    title: pick('title', D.title),
    email: pick('email', D.email),
    phone: pick('phone', D.phone),
    loc: pick('loc', D.loc),
    linkedin: pick('linkedin', D.linkedin),
    github: pick('github', D.github),
    summary: pick('summary', D.summary),
    skills: Array.isArray(source.skills) ? [...source.skills] : [],
    langs: Array.isArray(source.langs) ? [...source.langs] : [],
    edu: Array.isArray(source.edu) ? source.edu.map((entry) => ({ ...entry })) : [],
    exp: Array.isArray(source.exp) ? source.exp.map((entry) => ({ ...entry })) : [],
    proj: Array.isArray(source.proj) ? source.proj.map((entry) => ({ ...entry })) : [],
    cert: Array.isArray(source.cert) ? source.cert.map((entry) => ({ ...entry })) : [],
    act: Array.isArray(source.act) ? source.act.map((entry) => ({ ...entry })) : [],
    pub: Array.isArray(source.pub) ? source.pub.map((entry) => ({ ...entry })) : [],
    ach: pick('ach', D.ach),
    ref: pick('ref', D.ref),
    hide,
  };
}

const EMPTY_SIGNATURE = signature(fromApi({ profile: {}, version: 0 }));

function isRetryable(error) {
  const status = error?.statusCode;
  return status === 0 || (typeof status === 'number' && status >= 500);
}

function backoffMs(failureStreak) {
  return Math.min(30_000, 1000 * 2 ** Math.max(0, failureStreak - 1));
}

export function friendlyField(path) {
  const direct = {
    contactEmail: 'Email',
    linkedinUrl: 'LinkedIn',
    githubUrl: 'GitHub or portfolio',
    fullName: 'Name',
    headline: 'Title',
    summary: 'Summary',
    phone: 'Phone',
    location: 'Location',
  };
  if (direct[path]) return direct[path];
  const special = [
    [/^education\.(\d+)\.passingYear$/, (number) => `Education ${number}: Passing year`],
    [/^education\.(\d+)\.resultValue$/, (number) => `Education ${number}: Result`],
    [/^experience\.(\d+)\.startMonth$/, (number) => `Experience ${number}: Start month`],
    [/^experience\.(\d+)\.endMonth$/, (number) => `Experience ${number}: End month`],
    [/^projects\.(\d+)\.url$/, (number) => `Project ${number}: Link`],
  ];
  for (const [pattern, label] of special) {
    const match = pattern.exec(path);
    if (match) return label(Number(match[1]) + 1);
  }

  const sections = {
    education: {
      institute: 'Institute', degree: 'Degree', major: 'Major', thesis: 'Thesis',
    },
    experience: {
      company: 'Company', role: 'Role', location: 'Location', description: 'Description',
    },
    projects: {
      name: 'Name', techStack: 'Tech stack', description: 'Description',
    },
    certifications: { name: 'Name', issuer: 'Issuer', year: 'Year' },
    activities: {
      organisation: 'Organisation', role: 'Role', period: 'Period', description: 'Description',
    },
    publications: { title: 'Title', venue: 'Venue', year: 'Year' },
  };
  const sectionMatch = /^(education|experience|projects|certifications|activities|publications)\.(\d+)\.([^.]+)$/.exec(path);
  if (sectionMatch) {
    const [, section, index, field] = sectionMatch;
    const label = sections[section][field];
    const sectionName = {
      education: 'Education',
      experience: 'Experience',
      projects: 'Project',
      certifications: 'Certification',
      activities: 'Activity',
      publications: 'Publication',
    }[section];
    if (label) return `${sectionName} ${Number(index) + 1}: ${label}`;
  }
  const indexedMatch = /^(skills|languages)\.(\d+)$/.exec(path);
  if (indexedMatch) {
    const section = indexedMatch[1] === 'skills' ? 'Skill' : 'Language';
    return `${section} ${Number(indexedMatch[2]) + 1}`;
  }
  return path || 'Profile';
}

function validationNotice(error) {
  const detail = error?.details?.[0];
  if (!detail || typeof detail !== 'object') return PROFILE_NOTICES.saveFailed;
  const field = typeof detail.field === 'string' ? detail.field : '';
  const message = typeof detail.message === 'string' ? detail.message : 'is invalid';
  return `Could not save: ${friendlyField(field)}: ${message}`;
}

export function createProfileSync({
  api,
  email,
  storage = defaultStorage(),
  timers = defaultTimers,
  notify = () => {},
  onData = () => {},
  onStatus = () => {},
}) {
  const legacyKey = `ca:${email}`;
  let data = fromApi({ profile: {}, version: 0 });
  let version = 0;
  let loaded = false;
  let savedSignature = signature(data);
  let loadPromise = null;
  let timer = null;
  let inFlight = null;
  let queued = false;
  let failureStreak = 0;
  let notifiedThisStreak = false;
  const validationReminders = new Map();
  let disposed = false;

  function emitStatus(next) {
    onStatus(next);
  }

  function clearTimer() {
    if (timer !== null) {
      timers.clearTimeout(timer);
      timer = null;
    }
  }

  function clearValidationReminders() {
    for (const timeout of validationReminders.values()) timers.clearTimeout(timeout);
    validationReminders.clear();
  }

  function schedule(delay) {
    if (disposed) return;
    clearTimer();
    timer = timers.setTimeout(() => {
      timer = null;
      void saveNow({ keepalive: false });
    }, delay);
  }

  function readLegacy() {
    if (storage === null) return null;
    try {
      const raw = storage.getItem(legacyKey);
      if (!raw) return null;
      return normalizeLegacy(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  async function importLegacy(serverResponse) {
    const legacy = readLegacy();
    if (legacy === null || signature(legacy) === EMPTY_SIGNATURE) {
      return { data: fromApi(serverResponse), version: serverResponse?.version ?? 0 };
    }

    try {
      const saved = await api.put(toApi(legacy, 0), { keepalive: false });
      if (storage !== null) storage.removeItem(legacyKey);
      return { data: legacy, version: saved?.version ?? 1 };
    } catch (error) {
      if (error?.statusCode === 400 && error?.code === 'VALIDATION_ERROR') {
        notify(PROFILE_NOTICES.importRejected);
      } else {
        notify(PROFILE_NOTICES.importFailed);
      }
      return { data: fromApi(serverResponse), version: serverResponse?.version ?? 0 };
    }
  }

  function load() {
    if (loaded) return Promise.resolve(data);
    if (loadPromise !== null) return loadPromise;
    emitStatus('loading');
    loadPromise = (async () => {
      try {
        const response = await api.get();
        let next = fromApi(response);
        let nextVersion = response?.version ?? 0;

        if (nextVersion === 0) {
          const imported = await importLegacy(response);
          next = imported.data;
          nextVersion = imported.version;
        }

        data = next;
        version = nextVersion;
        loaded = true;
        failureStreak = 0;
        notifiedThisStreak = false;
        savedSignature = signature(data);
        onData(data);
        emitStatus('ready');
        return data;
      } catch {
        loaded = false;
        emitStatus('error');
        notify(PROFILE_NOTICES.loadFailed);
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
    if (!loaded) return;
    if (signature(data) === savedSignature) {
      clearTimer();
      return;
    }
    schedule(PROFILE_DEBOUNCE_MS);
  }

  async function reloadAfterConflict() {
    try {
      const response = await api.get();
      data = fromApi(response);
      version = response?.version ?? 0;
      savedSignature = signature(data);
      failureStreak = 0;
      notifiedThisStreak = false;
      queued = false;
      clearTimer();
      onData(data);
      notify(PROFILE_NOTICES.conflict);
    } catch {
      notify(PROFILE_NOTICES.reloadFailed);
    }
  }

  async function saveNow({ keepalive }) {
    if (disposed || !loaded) return false;
    if (inFlight !== null) {
      queued = true;
      return inFlight;
    }
    if (signature(data) === savedSignature) return true;

    const snapshot = data;
    const sentVersion = version;
    const payload = toApi(snapshot, sentVersion);

    inFlight = (async () => {
      try {
        const response = await api.put(payload, { keepalive });
        version =
          typeof response?.version === 'number' ? response.version : sentVersion + 1;
        savedSignature = signature(snapshot);
        failureStreak = 0;
        notifiedThisStreak = false;
        clearValidationReminders();

        if (queued) {
          queued = false;
          schedule(0);
        } else if (signature(data) !== savedSignature && timer === null) {
          schedule(0);
        }
        return true;
      } catch (error) {
        if (error?.statusCode === 409) {
          await reloadAfterConflict();
          return false;
        }
        if (isRetryable(error)) {
          failureStreak += 1;
          if (!notifiedThisStreak) {
            notifiedThisStreak = true;
            notify(PROFILE_NOTICES.saveRetry);
          }
          schedule(backoffMs(failureStreak));
          return false;
        }
        if (error?.statusCode === 400 && error?.code === 'VALIDATION_ERROR') {
          const message = validationNotice(error);
          if (!validationReminders.has(message)) {
            const timeout = timers.setTimeout(() => {
              if (validationReminders.get(message) === timeout) {
                validationReminders.delete(message);
              }
            }, PROFILE_VALIDATION_REMINDER_MS);
            validationReminders.set(message, timeout);
            notify(message);
          }
          return false;
        }
        notify(PROFILE_NOTICES.saveFailed);
        return false;
      } finally {
        inFlight = null;
      }
    })();

    return inFlight;
  }

  async function flush() {
    clearTimer();
    if (!loaded) return false;
    if (inFlight !== null) {
      await inFlight;
      if (!loaded) return false;
    }
    if (signature(data) === savedSignature) return true;
    const json = JSON.stringify(toApi(data, version));
    const keepalive = new TextEncoder().encode(json).length < PROFILE_MAX_KEEPALIVE_BYTES;
    return saveNow({ keepalive });
  }

  function dispose() {
    disposed = true;
    clearTimer();
  }

  function activate() {
    disposed = false;
  }

  return { load, update, flush, dispose, activate };
}

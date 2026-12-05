import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProfileSync, PROFILE_NOTICES } from './profileSync.js';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function serverProfile(overrides = {}) {
  return { fullName: 'Server', ...overrides };
}

describe('profile sync', () => {
  let api;
  let storage;
  let notify;
  let onData;
  let onStatus;

  beforeEach(() => {
    vi.useFakeTimers();
    api = {
      get: vi.fn().mockResolvedValue({ profile: serverProfile(), version: 1 }),
      put: vi.fn().mockResolvedValue({ profile: serverProfile(), version: 2 }),
    };
    storage = memoryStorage();
    notify = vi.fn();
    onData = vi.fn();
    onStatus = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function create() {
    return createProfileSync({
      api,
      email: 'ada@example.com',
      storage,
      notify,
      onData,
      onStatus,
    });
  }

  it('never saves before the initial load succeeds', async () => {
    const sync = create();
    sync.update({ name: 'Before load' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.put).not.toHaveBeenCalled();

    api.get.mockRejectedValueOnce(new Error('down'));
    await sync.load();
    sync.update({ name: 'After failure' });
    await vi.advanceTimersByTimeAsync(5000);

    expect(api.put).not.toHaveBeenCalled();
    expect(onStatus).toHaveBeenCalledWith('error');
    expect(notify).toHaveBeenCalledWith(PROFILE_NOTICES.loadFailed);
  });

  it('debounces and coalesces updates into one save', async () => {
    const sync = create();
    const initial = await sync.load();

    sync.update({ ...initial, name: 'A' });
    await vi.advanceTimersByTimeAsync(1499);
    expect(api.put).not.toHaveBeenCalled();

    sync.update({ ...initial, name: 'B' });
    await vi.advanceTimersByTimeAsync(1500);

    expect(api.put).toHaveBeenCalledTimes(1);
    expect(api.put.mock.calls[0][0]).toMatchObject({ fullName: 'B', version: 1 });
  });

  it('serializes saves and performs exactly one follow-up for edits during a save', async () => {
    const first = deferred();
    api.put.mockImplementationOnce(() => first.promise).mockResolvedValueOnce({
      profile: serverProfile({ fullName: 'B' }),
      version: 3,
    });
    const sync = create();
    const initial = await sync.load();

    sync.update({ ...initial, name: 'A' });
    await vi.advanceTimersByTimeAsync(1500);
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(api.put.mock.calls[0][0]).toMatchObject({ fullName: 'A', version: 1 });

    sync.update({ ...initial, name: 'B' });
    await vi.advanceTimersByTimeAsync(1500);
    expect(api.put).toHaveBeenCalledTimes(1);

    first.resolve({ profile: serverProfile({ fullName: 'A' }), version: 2 });
    await vi.advanceTimersByTimeAsync(0);

    expect(api.put).toHaveBeenCalledTimes(2);
    expect(api.put.mock.calls[1][0]).toMatchObject({ fullName: 'B', version: 2 });
  });

  it('reloads from the server on 409 and reports the conflict once', async () => {
    api.put.mockRejectedValueOnce({ statusCode: 409, code: 'CONFLICT' });
    api.get
      .mockResolvedValueOnce({ profile: serverProfile(), version: 1 })
      .mockResolvedValueOnce({ profile: serverProfile({ fullName: 'Server B' }), version: 2 });
    const sync = create();
    const initial = await sync.load();

    sync.update({ ...initial, name: 'Local B' });
    await vi.advanceTimersByTimeAsync(1500);

    expect(api.get).toHaveBeenCalledTimes(2);
    expect(onData).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Server B' }));
    expect(notify).toHaveBeenCalledWith(PROFILE_NOTICES.conflict);
  });

  it('retries network and 5xx failures with backoff and notifies once per streak', async () => {
    api.put
      .mockRejectedValueOnce({ statusCode: 503 })
      .mockRejectedValueOnce({ statusCode: 0 })
      .mockResolvedValueOnce({ profile: serverProfile({ fullName: 'Saved' }), version: 3 });
    const sync = create();
    const initial = await sync.load();

    sync.update({ ...initial, name: 'Saved' });
    await vi.advanceTimersByTimeAsync(1500);
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(PROFILE_NOTICES.saveRetry);

    await vi.advanceTimersByTimeAsync(999);
    expect(api.put).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(api.put).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2000);
    expect(api.put).toHaveBeenCalledTimes(3);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('reminds about repeated validation failures every 30 seconds without retrying or losing edits', async () => {
    const errorFor = (field) => ({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      details: [{ field, message: 'is invalid' }],
    });
    const validationError = errorFor('education.0.passingYear');
    api.put
      .mockRejectedValueOnce(validationError)
      .mockRejectedValueOnce(validationError)
      .mockRejectedValueOnce(errorFor('contactEmail'))
      .mockRejectedValueOnce(validationError)
      .mockResolvedValueOnce({ profile: serverProfile(), version: 2 })
      .mockRejectedValueOnce(validationError);
    const sync = create();
    const initial = await sync.load();
    const firstEdit = { ...initial, name: 'Local A' };

    sync.update(firstEdit);
    await vi.advanceTimersByTimeAsync(1500);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenLastCalledWith('Could not save: Education 1: Passing year: is invalid');
    expect(onData).toHaveBeenLastCalledWith(firstEdit);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.put).toHaveBeenCalledTimes(1);

    const secondEdit = { ...firstEdit, name: 'Local B' };
    sync.update(secondEdit);
    await vi.advanceTimersByTimeAsync(1500);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(onData).toHaveBeenLastCalledWith(secondEdit);

    const thirdEdit = { ...secondEdit, name: 'Local C' };
    sync.update(thirdEdit);
    await vi.advanceTimersByTimeAsync(1500);
    expect(api.put).toHaveBeenCalledTimes(3);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenLastCalledWith('Could not save: Email: is invalid');
    expect(onData).toHaveBeenLastCalledWith(thirdEdit);

    await vi.advanceTimersByTimeAsync(27_000);
    const fourthEdit = { ...thirdEdit, name: 'Local D' };
    sync.update(fourthEdit);
    await vi.advanceTimersByTimeAsync(1500);
    expect(api.put).toHaveBeenCalledTimes(4);
    expect(notify).toHaveBeenCalledTimes(3);
    expect(onData).toHaveBeenLastCalledWith(fourthEdit);

    const successfulEdit = { ...fourthEdit, name: 'Local E' };
    sync.update(successfulEdit);
    await vi.advanceTimersByTimeAsync(1500);
    expect(api.put).toHaveBeenCalledTimes(5);

    const finalEdit = { ...successfulEdit, name: 'Local F' };
    sync.update(finalEdit);
    await vi.advanceTimersByTimeAsync(1500);
    expect(api.put).toHaveBeenCalledTimes(6);
    expect(notify).toHaveBeenCalledTimes(4);
    expect(onData).toHaveBeenLastCalledWith(finalEdit);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.put).toHaveBeenCalledTimes(6);
  });

  it('formats nested validation paths with friendly field names', async () => {
    const cases = [
      ['education.2.institute', 'Education 3: Institute'],
      ['education.2.degree', 'Education 3: Degree'],
      ['education.2.major', 'Education 3: Major'],
      ['education.2.thesis', 'Education 3: Thesis'],
      ['education.2.passingYear', 'Education 3: Passing year'],
      ['education.2.resultValue', 'Education 3: Result'],
      ['experience.1.company', 'Experience 2: Company'],
      ['experience.1.role', 'Experience 2: Role'],
      ['experience.1.location', 'Experience 2: Location'],
      ['experience.1.description', 'Experience 2: Description'],
      ['experience.1.startMonth', 'Experience 2: Start month'],
      ['experience.1.endMonth', 'Experience 2: End month'],
      ['projects.0.name', 'Project 1: Name'],
      ['projects.0.techStack', 'Project 1: Tech stack'],
      ['projects.0.description', 'Project 1: Description'],
      ['projects.0.url', 'Project 1: Link'],
      ['certifications.3.name', 'Certification 4: Name'],
      ['certifications.3.issuer', 'Certification 4: Issuer'],
      ['certifications.3.year', 'Certification 4: Year'],
      ['activities.1.organisation', 'Activity 2: Organisation'],
      ['activities.1.role', 'Activity 2: Role'],
      ['activities.1.period', 'Activity 2: Period'],
      ['activities.1.description', 'Activity 2: Description'],
      ['publications.2.title', 'Publication 3: Title'],
      ['publications.2.venue', 'Publication 3: Venue'],
      ['publications.2.year', 'Publication 3: Year'],
      ['skills.4', 'Skill 5'],
      ['languages.2', 'Language 3'],
      ['customField.0.value', 'customField.0.value'],
    ];
    const sync = create();
    let data = await sync.load();

    for (const [index, [field, friendly]] of cases.entries()) {
      api.put.mockRejectedValueOnce({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        details: [{ field, message: 'is invalid' }],
      });
      data = { ...data, name: `Edit ${index}` };
      sync.update(data);
      await vi.advanceTimersByTimeAsync(1500);
      expect(notify).toHaveBeenLastCalledWith(`Could not save: ${friendly}: is invalid`);
    }
    expect(api.put).toHaveBeenCalledTimes(cases.length);
  });

  it('shares concurrent loads and does not overwrite local edits after loading', async () => {
    storage.setItem('ca:ada@example.com', JSON.stringify({ name: 'Legacy', skills: ['Old'] }));
    const pendingGet = deferred();
    api.get.mockImplementationOnce(() => pendingGet.promise);
    const sync = create();

    const firstLoad = sync.load();
    const secondLoad = sync.load();
    expect(api.get).toHaveBeenCalledTimes(1);
    pendingGet.resolve({ profile: {}, version: 0 });
    const [firstData, secondData] = await Promise.all([firstLoad, secondLoad]);

    expect(firstData.name).toBe('Legacy');
    expect(secondData).toBe(firstData);
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(storage.getItem('ca:ada@example.com')).toBeNull();

    const localEdit = { ...firstData, name: 'Unsaved local edit' };
    sync.update(localEdit);
    const repeatedLoad = await sync.load();
    expect(repeatedLoad).toBe(localEdit);
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(onData).toHaveBeenLastCalledWith(localEdit);
  });

  it('does not repeat a legacy import across dispose, activate, and load', async () => {
    storage.setItem('ca:ada@example.com', JSON.stringify({ name: 'Legacy', skills: ['Old'] }));
    api.get.mockResolvedValueOnce({ profile: {}, version: 0 });
    const pendingImport = deferred();
    api.put.mockImplementationOnce(() => pendingImport.promise);
    const sync = create();

    const firstLoad = sync.load();
    await Promise.resolve();
    await Promise.resolve();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.put).toHaveBeenCalledTimes(1);
    sync.dispose();
    sync.activate();
    const remountLoad = sync.load();
    expect(remountLoad).toBe(firstLoad);

    pendingImport.resolve({ profile: serverProfile({ fullName: 'Legacy' }), version: 1 });
    const [firstData, remountData] = await Promise.all([firstLoad, remountLoad]);
    expect(firstData.name).toBe('Legacy');
    expect(remountData).toBe(firstData);
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(storage.getItem('ca:ada@example.com')).toBeNull();
  });

  it('can be disposed and reactivated across a simulated remount', async () => {
    const sync = create();
    const initial = await sync.load();
    sync.dispose();
    sync.activate();
    sync.update({ ...initial, name: 'After remount' });
    await vi.advanceTimersByTimeAsync(1500);

    expect(api.put).toHaveBeenCalledTimes(1);
    expect(api.put.mock.calls[0][0]).toMatchObject({ fullName: 'After remount' });
  });

  it('imports a legacy profile when the server is empty and removes the key after success', async () => {
    storage.setItem('ca:ada@example.com', JSON.stringify({ name: 'Legacy', skills: ['Old'] }));
    api.get.mockResolvedValueOnce({ profile: {}, version: 0 });
    api.put.mockResolvedValueOnce({ profile: serverProfile({ fullName: 'Legacy' }), version: 1 });
    const sync = create();

    const data = await sync.load();

    expect(data.name).toBe('Legacy');
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(api.put.mock.calls[0][0]).toMatchObject({ fullName: 'Legacy', version: 0 });
    expect(storage.getItem('ca:ada@example.com')).toBeNull();
  });

  it('skips legacy import when the server already has data and leaves the key untouched', async () => {
    storage.setItem('ca:ada@example.com', JSON.stringify({ name: 'Legacy' }));
    api.get.mockResolvedValueOnce({ profile: serverProfile({ fullName: 'Server' }), version: 4 });
    const sync = create();

    const data = await sync.load();

    expect(data.name).toBe('Server');
    expect(api.put).not.toHaveBeenCalled();
    expect(storage.getItem('ca:ada@example.com')).not.toBeNull();
  });

  it('keeps the legacy key when import is rejected by validation', async () => {
    storage.setItem('ca:ada@example.com', JSON.stringify({ name: 'Legacy' }));
    api.get.mockResolvedValueOnce({ profile: {}, version: 0 });
    api.put.mockRejectedValueOnce({ statusCode: 400, code: 'VALIDATION_ERROR' });
    const sync = create();

    const data = await sync.load();

    expect(data.name).toBe('');
    expect(storage.getItem('ca:ada@example.com')).not.toBeNull();
    expect(notify).toHaveBeenCalledWith(PROFILE_NOTICES.importRejected);
  });

  it('flushes pending edits immediately with keepalive', async () => {
    const sync = create();
    const initial = await sync.load();
    sync.update({ ...initial, name: 'Flushed' });

    await sync.flush();

    expect(api.put).toHaveBeenCalledTimes(1);
    expect(api.put.mock.calls[0][0]).toMatchObject({ fullName: 'Flushed', version: 1 });
    expect(api.put.mock.calls[0][1]).toEqual({ keepalive: true });
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function storageMock() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
    _map: map,
  };
}

describe('assistantStore', () => {
  let api;
  let store;
  let sessionStorage;
  let localStorage;

  beforeEach(async () => {
    vi.resetModules();
    api = {
      getConversations: vi.fn().mockResolvedValue({ items: [], max: 50 }),
      getConversation: vi.fn().mockResolvedValue({ conversation: null, messages: [] }),
      sendAssistantMessage: vi.fn(),
      sendAssistantMessageStream: vi.fn((message, conversationId) => api.sendAssistantMessage(message, conversationId)),
      deleteConversation: vi.fn().mockResolvedValue({}),
      getAssistantSettings: vi.fn().mockResolvedValue({ careerGoal: null }),
      saveAssistantSettings: vi.fn().mockResolvedValue({ careerGoal: 'saved' }),
      assistantErrorText: vi.fn((err) => err?.message || 'mapped error'),
    };
    vi.doMock('./assistant.js', () => api);
    sessionStorage = storageMock();
    localStorage = storageMock();
    vi.stubGlobal('sessionStorage', sessionStorage);
    vi.stubGlobal('localStorage', localStorage);
    store = await import('./assistantStore.js');
  });

  it('keeps a pending send running with no subscribers and resolves into the conversation cache', async () => {
    const pending = deferred();
    api.getConversations.mockResolvedValue({ items: [], max: 50 });
    await store.init();
    api.sendAssistantMessage.mockReturnValue(pending.promise);
    const sendPromise = store.send('hello');
    expect(store.getState().pending?.userText).toBe('hello');
    // no subscribers at all
    pending.resolve({
      conversation: { id: 'c1', title: 'hello', createdAt: 't', updatedAt: 't' },
      userMessage: { content: 'hello' },
      assistantMessage: { content: 'answer', toolsUsed: ['get_profile'], actions: [] },
    });
    await sendPromise;
    const s = store.getState();
    expect(s.pending).toBeNull();
    expect(s.messages.c1.map((m) => m.content)).toEqual(['hello', 'answer']);
    expect(s.currentId).toBe('c1');
  });

  it('caches the answer in its own conversation when user selected another conversation meanwhile', async () => {
    const pending = deferred();
    api.getConversations.mockResolvedValue({ items: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }], max: 50 });
    api.getConversation.mockImplementation((id) => Promise.resolve({
      conversation: { id },
      messages: [{ role: 'USER', content: `old-${id}` }],
    }));
    await store.init();
    // init selected most recent (a)
    expect(store.getState().currentId).toBe('a');

    api.sendAssistantMessage.mockReturnValue(pending.promise);
    const sendPromise = store.send('question for a');

    // switch to conversation b while pending
    await store.select('b');
    expect(store.getState().currentId).toBe('b');
    expect(store.isPendingForCurrentChat()).toBe(false);

    pending.resolve({
      conversation: { id: 'a', title: 'A', updatedAt: 't2' },
      userMessage: { content: 'question for a' },
      assistantMessage: { content: 'answer for a', toolsUsed: [], actions: [] },
    });
    api.getConversations.mockResolvedValue({ items: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }], max: 50 });
    await sendPromise;

    const s = store.getState();
    expect(s.currentId).toBe('b'); // stayed on b
    expect(s.messages.a.some((m) => m.content === 'answer for a')).toBe(true);
    expect(s.messages.b.some((m) => m.content === 'answer for a')).toBe(false);
  });

  it('keeps a new chat result out of the current conversation when user switched away', async () => {
    const pending = deferred();
    api.getConversations.mockResolvedValue({ items: [{ id: 'existing', title: 'Existing' }], max: 50 });
    api.getConversation.mockResolvedValue({ conversation: { id: 'existing' }, messages: [{ role: 'USER', content: 'old' }] });
    await store.init();
    store.newChat();
    expect(store.getState().currentId).toBe('');

    api.sendAssistantMessage.mockReturnValue(pending.promise);
    const sendPromise = store.send('new chat msg');

    // user switches to existing conversation before reply arrives
    await store.select('existing');
    expect(store.getState().currentId).toBe('existing');

    pending.resolve({
      conversation: { id: 'newc', title: 'new chat msg', createdAt: 't', updatedAt: 't' },
      userMessage: { content: 'new chat msg' },
      assistantMessage: { content: 'new answer', toolsUsed: [], actions: [] },
    });
    api.getConversations.mockResolvedValue({ items: [{ id: 'newc', title: 'new chat msg' }, { id: 'existing', title: 'Existing' }], max: 50 });
    await sendPromise;

    const s = store.getState();
    expect(s.currentId).toBe('existing'); // not hijacked
    expect(s.conversations.some((c) => c.id === 'newc')).toBe(true);
    expect(s.messages.newc.map((m) => m.content)).toEqual(['new chat msg', 'new answer']);
    expect(s.messages.existing.some((m) => m.content === 'new answer')).toBe(false);
  });

  it('unsubscribe and resubscribe shows pending state then result', async () => {
    const pending = deferred();
    api.getConversations.mockResolvedValue({ items: [{ id: 'a', title: 'A' }], max: 50 });
    api.getConversation.mockResolvedValue({ conversation: { id: 'a' }, messages: [] });
    await store.init();

    const seen = [];
    const unsub = store.subscribe(() => seen.push(store.getState().pending?.userText || null));
    api.sendAssistantMessage.mockReturnValue(pending.promise);
    const sendPromise = store.send('hi');
    unsub(); // unsubscribe while pending

    expect(store.isPendingForCurrentChat()).toBe(true);
    expect(store.getCurrentMessages().map((m) => m.content)).toContain('hi');

    const seen2 = [];
    store.subscribe(() => seen2.push(store.getState().pending));
    pending.resolve({
      conversation: { id: 'a', title: 'A', updatedAt: 't2' },
      userMessage: { content: 'hi' },
      assistantMessage: { content: 'done', toolsUsed: [], actions: [] },
    });
    await sendPromise;
    expect(seen2.some((p) => p === null)).toBe(true);
    expect(store.getState().messages.a.some((m) => m.content === 'done')).toBe(true);
    expect(seen.length).toBeGreaterThan(0); // saw pending while subscribed
  });

  it('first init opens the most recent conversation and restores from sessionStorage id', async () => {
    api.getConversations.mockResolvedValue({ items: [{ id: 'recent', title: 'Recent' }, { id: 'old', title: 'Old' }], max: 50 });
    api.getConversation.mockImplementation((id) => Promise.resolve({ conversation: { id }, messages: [{ role: 'USER', content: `msg-${id}` }] }));
    await store.init();
    expect(store.getState().currentId).toBe('recent');
    expect(store.getState().messages.recent[0].content).toBe('msg-recent');

    // simulate reload: fresh module, sessionStorage keeps id
    vi.resetModules();
    vi.doMock('./assistant.js', () => api);
    vi.stubGlobal('sessionStorage', sessionStorage);
    vi.stubGlobal('localStorage', localStorage);
    store = await import('./assistantStore.js');
    sessionStorage.setItem('assistant.currentConversationId', 'old');
    api.getConversation.mockClear();
    await store.init();
    expect(store.getState().currentId).toBe('old');
    expect(api.getConversation).toHaveBeenCalledWith('old');
  });

  it('newChat stays empty until send', async () => {
    api.getConversations.mockResolvedValue({ items: [{ id: 'recent', title: 'Recent' }], max: 50 });
    api.getConversation.mockResolvedValue({ conversation: { id: 'recent' }, messages: [{ role: 'USER', content: 'old' }] });
    await store.init();
    store.newChat();
    expect(store.getState().currentId).toBe('');
    expect(store.getCurrentMessages()).toEqual([]);
    expect(sessionStorage.getItem('assistant.currentConversationId')).toBeNull();
  });

  it('falls back safely when stored id is stale/deleted', async () => {
    sessionStorage.setItem('assistant.currentConversationId', 'missing');
    api.getConversations.mockResolvedValue({ items: [{ id: 'real', title: 'Real' }], max: 50 });
    api.getConversation.mockResolvedValue({ conversation: { id: 'real' }, messages: [] });
    await store.init();
    expect(store.getState().currentId).toBe('real');
  });

  it('restores draft and sets notice on failure', async () => {
    api.getConversations.mockResolvedValue({ items: [], max: 50 });
    await store.init();
    api.sendAssistantMessage.mockRejectedValue({ code: 'AI_INVALID_RESPONSE', statusCode: 502 });
    api.assistantErrorText.mockReturnValue("The assistant's answer was not usable. Try again.");
    await expect(store.send('my prompt')).rejects.toMatchObject({ statusCode: 502 });
    const s = store.getState();
    expect(s.draft).toBe('my prompt');
    expect(s.notice).toBe("The assistant's answer was not usable. Try again.");
    expect(s.pending).toBeNull();
  });

  it('ignores a second send while pending', async () => {
    const pending = deferred();
    api.getConversations.mockResolvedValue({ items: [], max: 50 });
    await store.init();
    api.sendAssistantMessage.mockReturnValue(pending.promise);
    const p1 = store.send('first');
    const p2 = await store.send('second');
    expect(p2).toBeNull();
    expect(api.sendAssistantMessage).toHaveBeenCalledTimes(1);
    pending.resolve({ conversation: { id: 'c1', title: 't', createdAt: 't', updatedAt: 't' }, userMessage: { content: 'first' }, assistantMessage: { content: 'ok', toolsUsed: [], actions: [] } });
    await p1;
  });

  it('delete of current conversation resets to an empty chat', async () => {
    api.getConversations.mockResolvedValue({ items: [{ id: 'a', title: 'A' }], max: 50 });
    api.getConversation.mockResolvedValue({ conversation: { id: 'a' }, messages: [{ role: 'USER', content: 'hi' }] });
    await store.init();
    expect(store.getState().currentId).toBe('a');
    await store.remove('a'); // arms
    expect(store.getState().confirmDelete).toBe('a');
    await store.remove('a'); // confirms
    const s = store.getState();
    expect(s.currentId).toBe('');
    expect(s.conversations).toEqual([]);
    expect(store.getCurrentMessages()).toEqual([]);
    expect(sessionStorage.getItem('assistant.currentConversationId')).toBeNull();
  });

  it('stores only the conversation id in sessionStorage and never stores chat content', async () => {
    const pending = deferred();
    api.getConversations.mockResolvedValue({ items: [], max: 50 });
    await store.init();
    api.sendAssistantMessage.mockReturnValue(pending.promise);
    const p = store.send('SECRET_MESSAGE_TEXT');
    pending.resolve({ conversation: { id: 'csecret', title: 'SECRET_MESSAGE_TEXT', createdAt: 't', updatedAt: 't' }, userMessage: { content: 'SECRET_MESSAGE_TEXT' }, assistantMessage: { content: 'SECRET_ANSWER', toolsUsed: [], actions: [] } });
    await p;

    const sessionValues = [...sessionStorage._map.values()].join('\n');
    const localValues = [...localStorage._map.values()].join('\n');
    expect(sessionValues).toContain('csecret');
    expect(sessionValues).not.toContain('SECRET_MESSAGE_TEXT');
    expect(sessionValues).not.toContain('SECRET_ANSWER');
    expect(localValues).not.toContain('SECRET_MESSAGE_TEXT');
    expect(localValues).not.toContain('SECRET_ANSWER');
    expect([...sessionStorage._map.keys()]).toEqual(['assistant.currentConversationId']);
  });

  it('streams status and deltas, clears on reset, and saves the final answer once', async () => {
    let pending;
    api.getConversations.mockResolvedValue({ items: [{ id: 'a', title: 'A' }], max: 50 });
    api.getConversation.mockResolvedValue({ conversation: { id: 'a' }, messages: [{ role: 'USER', content: 'old' }] });
    await store.init();
    api.sendAssistantMessageStream.mockImplementation((message, id, handlers) => new Promise((resolve, reject) => {
      pending = { resolve, reject, handlers };
    }));
    const sendPromise = store.send('stream please');
    pending.handlers.onStatus('thinking');
    expect(store.getState().pending.status).toBe('thinking');
    expect(store.getCurrentMessages().at(-1)).toMatchObject({ role: 'ASSISTANT', streaming: true, content: '' });
    pending.handlers.onStatus('tools', ['get_profile']);
    expect(store.getState().pending.tools).toEqual(['get_profile']);
    expect(store.getCurrentMessages().at(-1).toolsUsed).toEqual(['get_profile']);
    pending.handlers.onDelta('Draft ');
    pending.handlers.onDelta('answer');
    expect(store.getState().pending.text).toBe('Draft answer');
    expect(store.getCurrentMessages().at(-1).content).toBe('Draft answer');
    pending.handlers.onReset();
    expect(store.getState().pending.text).toBe('');
    pending.handlers.onDelta('Final answer.');
    pending.resolve({
      conversation: { id: 'a', title: 'A', updatedAt: 't2' },
      userMessage: { content: 'stream please' },
      assistantMessage: { content: 'Final answer.', toolsUsed: [], actions: [] },
    });
    await sendPromise;
    expect(store.getState().pending).toBeNull();
    expect(store.getState().messages.a.map((m) => m.content)).toEqual(['old', 'stream please', 'Final answer.']);
    expect([...sessionStorage._map.keys()]).toEqual(['assistant.currentConversationId']);
    expect([...sessionStorage._map.values()].join('')).not.toContain('Final answer');
    expect([...localStorage._map.values()].join('')).not.toContain('stream please');
  });

  it('waits 3s and reloads the conversation once to recover a saved answer after disconnect', async () => {
    let pending;
    api.getConversations.mockResolvedValue({ items: [{ id: 'a', title: 'A' }], max: 50 });
    api.getConversation.mockResolvedValue({ conversation: { id: 'a' }, messages: [{ role: 'USER', content: 'old' }] });
    await store.init();
    api.sendAssistantMessageStream.mockImplementation(() => new Promise((resolve, reject) => {
      pending = { resolve, reject };
    }));
    vi.useFakeTimers();
    try {
      const sendPromise = store.send('did it save?');
      pending.reject({ streamDisconnected: true, code: 'NETWORK_ERROR', statusCode: 0 });
      await vi.advanceTimersByTimeAsync(0);
      expect(store.getState().notice).toBe('Connection lost. Checking whether the answer was saved…');
      expect(store.getState().pending.status).toBe('reconnecting');
      api.getConversation.mockClear();
      api.getConversation.mockResolvedValue({
        conversation: { id: 'a' },
        messages: [
          { role: 'USER', content: 'old' },
          { role: 'USER', content: 'did it save?' },
          { role: 'ASSISTANT', content: 'Saved answer.' },
        ],
      });
      await vi.advanceTimersByTimeAsync(3000);
      await sendPromise;
      expect(api.getConversation).toHaveBeenCalledTimes(1);
      expect(api.getConversation).toHaveBeenCalledWith('a');
      expect(store.getState().pending).toBeNull();
      expect(store.getState().notice).toBe('');
      expect(store.getState().messages.a.map((m) => m.content)).toEqual(['old', 'did it save?', 'Saved answer.']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('restores the draft when disconnect recovery finds no saved answer', async () => {
    api.getConversations.mockResolvedValue({ items: [{ id: 'a', title: 'A' }], max: 50 });
    api.getConversation.mockResolvedValue({ conversation: { id: 'a' }, messages: [{ role: 'USER', content: 'old' }] });
    await store.init();
    api.sendAssistantMessageStream.mockRejectedValue({ streamDisconnected: true, code: 'NETWORK_ERROR', statusCode: 0 });
    vi.useFakeTimers();
    try {
      const sendPromise = store.send('unsaved question');
      await vi.advanceTimersByTimeAsync(3000);
      await expect(sendPromise).resolves.toMatchObject({ recovered: false });
      expect(store.getState().notice).toMatch(/Could not confirm/);
      expect(store.getState().pending).toBeNull();
      expect(store.getState().draft).toBe('unsaved question');
      expect(store.getState().messages.a.map((m) => m.content)).toEqual(['old']);
    } finally {
      vi.useRealTimers();
    }
  });
});

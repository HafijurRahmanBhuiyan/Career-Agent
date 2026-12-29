import { assistantErrorText, deleteConversation, getAssistantSettings, getConversation, getConversations, saveAssistantSettings, sendAssistantMessageStream } from './assistant.js';

const CURRENT_KEY = 'assistant.currentConversationId';
const RECONNECT_WAIT_MS = 3000;
const RECONNECT_NOTICE = 'Connection lost. Checking whether the answer was saved…';
const EMPTY = { conversations: [], currentId: '', messages: {}, pending: null, draft: '', notice: '', goal: '', loaded: false, loadingMessages: false, savingGoal: false, confirmDelete: '' };

let state = { ...EMPTY };
const listeners = new Set();
let initPromise = null;
let nextPendingId = 1;

function emit() { for (const listener of listeners) listener(); }
function setState(patch) { state = { ...state, ...patch }; emit(); }
function readCurrentId() { try { return sessionStorage.getItem(CURRENT_KEY) || ''; } catch { return ''; } }
function writeCurrentId(id) { try { if (id) sessionStorage.setItem(CURRENT_KEY, id); else sessionStorage.removeItem(CURRENT_KEY); } catch { /* storage unavailable */ } }
function normalizeMessages(items = []) { return items.map((item) => ({ role: item.role, content: item.content, toolsUsed: item.toolsUsed || [], actions: item.proposedActions || [] })); }
function upsertConversation(conversations, conversation) {
  const rest = conversations.filter((item) => item.id !== conversation.id);
  return [conversation, ...rest];
}

export function getState() { return state; }
export function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export function resetAssistantStore() {
  state = { ...EMPTY, messages: {} };
  initPromise = null;
  emit();
}

export async function init() {
  if (state.loaded) return state;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    let conversations = [];
    let goal = '';
    try {
      const [rows, settings] = await Promise.all([getConversations(), getAssistantSettings()]);
      conversations = rows.items || [];
      goal = settings.careerGoal || '';
    } catch {
      conversations = [];
      goal = '';
    }
    const remembered = readCurrentId();
    const rememberedExists = remembered && conversations.some((item) => item.id === remembered);
    const currentId = rememberedExists ? remembered : (conversations[0]?.id || '');
    if (currentId) writeCurrentId(currentId); else writeCurrentId('');
    setState({ conversations, goal, currentId, loaded: true, notice: '' });
    if (currentId) await selectConversation(currentId, { force: true });
    return state;
  })().finally(() => { initPromise = null; });
  return initPromise;
}

async function selectConversation(id, options = {}) {
  if (!id) return;
  const force = options.force === true;
  if (!force && state.currentId === id && state.messages[id]) {
    writeCurrentId(id);
    setState({ notice: '', confirmDelete: '' });
    return;
  }
  writeCurrentId(id);
  setState({ currentId: id, notice: '', confirmDelete: '', loadingMessages: !state.messages[id] });
  if (state.messages[id] && !force) return;
  try {
    const detail = await getConversation(id);
    if (state.currentId !== id) {
      setState({ messages: { ...state.messages, [id]: normalizeMessages(detail.messages) } });
      return;
    }
    setState({
      messages: { ...state.messages, [id]: normalizeMessages(detail.messages) },
      loadingMessages: false,
    });
  } catch {
    if (state.currentId === id) {
      setState({ loadingMessages: false, notice: 'Could not load this conversation.' });
    }
  }
}

export async function select(id) { return selectConversation(id); }

export function newChat() {
  writeCurrentId('');
  setState({ currentId: '', draft: '', notice: '', confirmDelete: '' });
}

export function setDraft(value) {
  const draft = String(value || '').slice(0, 2000);
  const patch = { draft };
  if (state.notice) patch.notice = '';
  setState(patch);
}

export function clearNotice() { if (state.notice) setState({ notice: '' }); }
export function setGoalDraft(value) { setState({ goal: String(value || '').slice(0, 1000) }); }

export async function saveGoal(careerGoal) {
  setState({ savingGoal: true });
  try {
    const result = await saveAssistantSettings(careerGoal);
    setState({ goal: result.careerGoal || '', savingGoal: false });
    return result;
  } catch (error) {
    setState({ savingGoal: false });
    throw error;
  }
}

export function armDelete(id) {
  setState({ confirmDelete: state.confirmDelete === id ? '' : id });
}

export async function remove(id) {
  if (state.confirmDelete !== id) {
    armDelete(id);
    return { confirmed: false };
  }
  try {
    await deleteConversation(id);
    const conversations = state.conversations.filter((item) => item.id !== id);
    const messages = { ...state.messages };
    delete messages[id];
    const wasCurrent = state.currentId === id;
    const currentId = wasCurrent ? '' : state.currentId;
    if (wasCurrent) writeCurrentId('');
    setState({ conversations, messages, currentId, confirmDelete: '', notice: '', draft: wasCurrent ? '' : state.draft });
    return { confirmed: true };
  } catch (error) {
    setState({ confirmDelete: '' });
    throw error;
  }
}

async function finishSend(result, turn) {
  const { startedOnNewChat, baseMessages, pending } = turn;
  const savedId = result.conversation.id;
  const savedMessages = [
    ...(state.messages[savedId] || (startedOnNewChat ? [] : baseMessages)),
    { role: 'USER', content: result.userMessage.content, toolsUsed: [], actions: [] },
    { role: 'ASSISTANT', content: result.assistantMessage.content, toolsUsed: result.assistantMessage.toolsUsed || [], actions: result.assistantMessage.actions || [] },
  ];
  // Deduplicate the optimistic user message when we appended it to an existing conversation.
  const deduped = [];
  for (const item of savedMessages) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.role === 'USER' && item.role === 'USER' && prev.content === item.content) {
      deduped[deduped.length - 1] = item;
      continue;
    }
    deduped.push(item);
  }
  let conversations = state.conversations;
  try { conversations = (await getConversations()).items || conversations; }
  catch { conversations = upsertConversation(state.conversations, { id: savedId, title: result.conversation.title, createdAt: result.conversation.createdAt, updatedAt: result.conversation.updatedAt }); }

  const messages = { ...state.messages, [savedId]: deduped };
  const stillOnNewChat = startedOnNewChat && state.currentId === '' && state.pending?.id === pending.id;
  if (stillOnNewChat) writeCurrentId(savedId);
  const patch = { conversations, messages, pending: null };
  if (stillOnNewChat) patch.currentId = savedId;
  // if user switched away from the new chat, keep their currentId/messages view untouched.
  setState(patch);
  return result;
}

async function recoverStream(turn) {
  const { content, conversationId, startedOnNewChat, optimistic, baseMessages, pending } = turn;
  setState({ pending: { ...pending, status: 'reconnecting', text: '' }, notice: RECONNECT_NOTICE });
  await new Promise((resolve) => setTimeout(resolve, RECONNECT_WAIT_MS));
  let conversations = state.conversations;
  try { conversations = (await getConversations()).items || conversations; } catch { /* keep cached list */ }
  const knownIds = new Set(state.conversations.map((item) => item.id));
  const targetId = conversationId || conversations.find((item) => !knownIds.has(item.id))?.id || conversations.find((item) => item.title === content.slice(0, 60))?.id || '';
  let detail = null;
  if (targetId) {
    try { detail = await getConversation(targetId); } catch { detail = null; }
  }
  const savedMessages = detail?.messages || [];
  const priorCount = conversationId ? baseMessages.length + 1 : 0;
  const saved = Boolean(detail && savedMessages.length > priorCount && savedMessages[savedMessages.length - 1]?.role === 'ASSISTANT');
  const patch = { conversations, pending: null };
  if (saved) {
    patch.messages = { ...state.messages, [targetId]: normalizeMessages(savedMessages) };
    patch.notice = '';
    if (startedOnNewChat && state.currentId === '' && state.pending?.id === pending.id) {
      patch.currentId = targetId;
      writeCurrentId(targetId);
    }
    setState(patch);
    return { recovered: true };
  }
  const messages = { ...state.messages };
  if (conversationId) messages[conversationId] = (messages[conversationId] || []).filter((item) => item !== optimistic);
  patch.messages = messages;
  patch.notice = 'Connection lost. Could not confirm whether the answer was saved.';
  patch.draft = state.draft || (targetId ? content : '');
  setState(patch);
  return { recovered: false };
}

export async function send(text) {
  const content = String(text ?? state.draft).trim();
  if (!content || state.pending || content.length > 2000) return null;
  const conversationId = state.currentId || undefined;
  const startedOnNewChat = !conversationId;
  const optimistic = { role: 'USER', content, toolsUsed: [], actions: [] };
  const baseMessages = conversationId ? (state.messages[conversationId] || []) : [];
  const messages = { ...state.messages };
  if (conversationId) messages[conversationId] = [...baseMessages, optimistic];
  const pending = { id: nextPendingId++, conversationId: conversationId || null, userText: content, startedAt: Date.now(), startedOnNewChat, status: 'thinking', text: '', tools: [] };
  setState({ pending, draft: '', notice: '', messages });

  const handlers = {
    onStatus: (status, tools) => {
      if (state.pending?.id !== pending.id) return;
      setState({ pending: { ...state.pending, status: status || '', ...(Array.isArray(tools) ? { tools } : {}) } });
    },
    onDelta: (delta) => {
      if (state.pending?.id !== pending.id || !delta) return;
      setState({ pending: { ...state.pending, text: state.pending.text + delta } });
    },
    onReset: () => {
      if (state.pending?.id !== pending.id) return;
      setState({ pending: { ...state.pending, text: '', tools: [] } });
    },
  };
  const turn = { content, conversationId, startedOnNewChat, optimistic, baseMessages, pending };

  try {
    const result = await sendAssistantMessageStream(content, conversationId, handlers);
    return await finishSend(result, turn);
  } catch (error) {
    if (error?.streamDisconnected === true) return recoverStream(turn);
    const message = assistantErrorText(error);
    const nextMessages = { ...state.messages };
    if (conversationId) {
      nextMessages[conversationId] = (nextMessages[conversationId] || []).filter((item) => item !== optimistic);
    }
    // For a new chat, no optimistic message was stored in messages[''].
    setState({
      pending: null,
      draft: state.draft || content,
      notice: message,
      messages: nextMessages,
    });
    throw error;
  }
}

export function getCurrentMessages() {
  const { currentId, messages, pending } = state;
  const base = currentId ? (messages[currentId] || []) : [];
  if (!pending) return base;
  let items;
  if (pending.conversationId && pending.conversationId === currentId) {
    const hasOptimistic = base.some((item) => item.role === 'USER' && item.content === pending.userText);
    items = hasOptimistic ? base : [...base, { role: 'USER', content: pending.userText, toolsUsed: [], actions: [] }];
  } else if (!pending.conversationId && !currentId && pending.startedOnNewChat) {
    items = [{ role: 'USER', content: pending.userText, toolsUsed: [], actions: [] }];
  } else {
    return base;
  }
  if (pending.status || pending.text) {
    items = [...items, { role: 'ASSISTANT', content: pending.text || '', toolsUsed: pending.tools || [], actions: [], streaming: true, status: pending.status || '' }];
  }
  return items;
}

export function isPendingForCurrentChat() {
  const { currentId, pending } = state;
  if (!pending) return false;
  if (pending.conversationId) return pending.conversationId === currentId;
  return !currentId && pending.startedOnNewChat === true;
}

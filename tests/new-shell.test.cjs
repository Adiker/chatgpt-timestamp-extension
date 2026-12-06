const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../src/content.js'), 'utf8')
  .replace(/\}\)\(\);\s*$/, 'globalThis.inspect = inspectNewShellTurn; globalThis.renderTimestamp = addNewShellTimestamp; globalThis.loadConversationTimestamps = loadConversationTimestamps; globalThis.requestTimestamps = requestConversationTimestamps; globalThis.getCache = () => conversationCache;})();');
const context = vm.createContext({
  window: { location: { pathname: '/c/server-conversation' }, addEventListener() {} },
  localStorage: { getItem() { return null; } },
  document: { body: {} },
  MutationObserver: class { observe() {} },
  setTimeout() {}, setInterval() {},
});
vm.runInContext(source, context);

function fixture({ entryId = 'local-chatgpt:temporary', ownerId = entryId,
  userTime = 1793958216.62, duplicateTurn = false, unitId = 'user-1',
  role = 'user', assistantTime = 1793958220, conflictingSnapshot = false,
  navigateDuringInspection = false, entryTimes = null, noSnapshot = false,
  assistantUnitId = 'assistant-1', assistantItems = 1, selectionId = null } = {}) {
  const user = { type: 'user-message', messageId: 'user-1', serverMessageId: 'user-1' };
  const assistant = { type: 'assistant-message', messageId: 'assistant-1', phase: 'final_answer' };
  const turn = { items: [user, ...Array.from({ length: assistantItems }, () => assistant)] };
  const entry = { id: 'turn-1', conversationId: entryId, turn, timestampTurns: entryTimes };
  const mapping = {
    'user-1': { id: 'user-1', message: { id: 'user-1', author: { role }, create_time: userTime } },
    'assistant-1': { id: 'assistant-1', message: { id: 'assistant-1', author: { role: 'assistant' }, create_time: assistantTime } },
  };
  const renderedTurn = { id: entry.id, turn };
  const snapshot = { renderedConversation: { mapping }, renderedTurns: duplicateTurn ? [renderedTurn, renderedTurn] : [renderedTurn] };
  const rootState = {};
  const root = { tag: 3, stateNode: rootState };
  rootState.current = root;
  const owner = { return: root, memoizedProps: { conversationId: ownerId }, memoizedState: { memoizedState: noSnapshot ? null : snapshot } };
  if (conflictingSnapshot) {
    owner.memoizedState.next = { memoizedState: {
      renderedConversation: { mapping: { ...mapping } }, renderedTurns: [renderedTurn],
    } };
  }
  const entryFiber = { return: owner, memoizedProps: { entry } };
  const leaf = { return: entryFiber };
  root.child = owner;
  owner.child = entryFiber;
  entryFiber.child = leaf;
  const unit = id => ({ getAttribute: () => id, querySelector: () => selectionId ? { getAttribute: () => selectionId } : null });
  return {
    __reactFiber$test: leaf,
    querySelector(selector) {
      if (selector.includes(':user')) {
        if (navigateDuringInspection) context.window.location.pathname = '/c/another-conversation';
        return unit(unitId);
      }
      if (selector.includes(':assistant')) return unit(assistantUnitId);
      return null;
    },
  };
}

function inspect(options, mapping = null) {
  context.window.location.pathname = '/c/server-conversation';
  return context.inspect(fixture(options), 'server-conversation', mapping);
}

test('resolves timestamps in local and URL-matched committed snapshots', () => {
  for (const options of [{}, { entryId: 'server-conversation' }]) {
    const result = inspect(options);
    assert.equal(result.userTimestamp, 1793958216.62);
    assert.equal(result.assistantTimestamp, 1793958220);
  }
});

test('resolves entry timestamps only for uniquely identified messages in the current conversation', () => {
  const entryTimes = [{ role: 'user', sentAtMs: 1793958216620 }, { role: 'assistant', sentAtMs: 1793958220000 }];
  const options = { entryId: 'server-conversation', noSnapshot: true, entryTimes };
  const result = inspect(options);
  assert.equal(result.userTimestamp, 1793958216.62);
  assert.equal(result.assistantTimestamp, null);
  for (const change of [
    { entryId: 'local-chatgpt:temporary' },
    { unitId: 'different-message' },
    { unitId: 'user-1 user-2' },
    { entryTimes: [...entryTimes, { role: 'user', sentAtMs: 1793958216620 }] },
    { entryTimes: [{ role: 'user', sentAtMs: null }] },
    { navigateDuringInspection: true },
  ]) assert.equal(inspect({ ...options, ...change }).userTimestamp, null, JSON.stringify(change));
  for (const change of [
    { assistantItems: 2 },
    { assistantUnitId: 'assistant-1 assistant-2' },
    { selectionId: 'assistant-2' },
  ]) assert.equal(inspect({ ...options, ...change }).assistantTimestamp, null, JSON.stringify(change));
  for (const change of [{ noSnapshot: false, duplicateTurn: true }, { noSnapshot: false, conflictingSnapshot: true }]) {
    assert.equal(inspect({ ...options, ...change }).userTimestamp, null, JSON.stringify(change));
  }
});

test('removes a stale timestamp when the current message is ambiguous', () => {
  let removed = false;
  const existing = { remove() { removed = true; } };
  const surface = { dataset: { timestampUserAdded: 'true' }, querySelector() { return existing; } };
  context.renderTimestamp(surface, 'user', null);
  assert.equal(removed, true);
  assert.equal(surface.dataset.timestampUserAdded, undefined);
});

test('uses source create_time for the matching assistant message and rejects ambiguous or mismatched identities', () => {
  const mapping = {
    'user-1': { id: 'user-1', message: { id: 'user-1', author: { role: 'user' }, create_time: 100 } },
    'assistant-1': { id: 'assistant-1', message: { id: 'assistant-1', author: { role: 'assistant' }, create_time: 123.5 } },
  };
  const options = { entryId: 'server-conversation', noSnapshot: true };
  assert.equal(inspect(options, mapping).assistantTimestamp, 123.5);
  assert.equal(inspect({ ...options, assistantUnitId: 'other' }, mapping).assistantTimestamp, null);
  const local = inspect({ ...options, entryId: 'local-chatgpt:temporary' }, mapping);
  assert.equal(local.userTimestamp, 100);
  assert.equal(local.assistantTimestamp, 123.5);
  assert.equal(inspect({ ...options, entryId: 'local-chatgpt:temporary', unitId: 'other' }, mapping).assistantTimestamp, null);
  assert.equal(inspect({ ...options, entryId: 'local-chatgpt:temporary' }, { ...mapping, 'user-1': undefined }).assistantTimestamp, null);
  assert.equal(inspect({ ...options, navigateDuringInspection: true }, mapping).assistantTimestamp, null);
  assert.equal(inspect(options, { ...mapping, 'user-1': undefined }).assistantTimestamp, null);
  assert.equal(inspect(options, { ...mapping, 'assistant-1': { ...mapping['assistant-1'], message: { ...mapping['assistant-1'].message, author: { role: 'user' } } } }).assistantTimestamp, null);
});

test('fetches only same-origin metadata and retains no conversation content', async () => {
  const requests = [];
  const savedFetch = context.fetch;
  context.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url === '/api/auth/session') return { ok: true, json: async () => ({ accessToken: 'test-token' }) };
    return { ok: true, json: async () => ({ conversation_id: 'server-conversation', mapping: {
      'assistant-1': { id: 'assistant-1', message: { id: 'assistant-1', author: { role: 'assistant' }, create_time: 123.5, content: 'private' } },
      'wrong-id': { id: 'different', message: { id: 'wrong-id', author: { role: 'assistant' }, create_time: 99 } },
    } }) };
  };
  try {
    const result = await context.loadConversationTimestamps('server-conversation');
    assert.equal(result['assistant-1'].message.create_time, 123.5);
    assert.equal(result['assistant-1'].message.content, undefined);
    assert.equal(result['wrong-id'], undefined);
    assert.deepEqual(requests.map(r => r.url), ['/api/auth/session', '/backend-api/conversation/server-conversation']);
    context.fetch = async () => ({ ok: true, json: async () => ({ accessToken: 'test-token', conversation_id: 'other', mapping: {} }) });
    await assert.rejects(context.loadConversationTimestamps('server-conversation'), /identity mismatch/);
  } finally { context.fetch = savedFetch; }
});

test('coalesces requests and discards a response after navigation', async () => {
  let release;
  let calls = 0;
  const pending = new Promise(resolve => { release = resolve; });
  const asyncContext = vm.createContext({
    window: { location: { pathname: '/c/server-conversation' }, addEventListener() {} },
    localStorage: { getItem(key) { return key.endsWith('user-only') ? 'false' : null; } },
    document: { body: {}, querySelectorAll() { return []; } },
    MutationObserver: class { observe() {} }, setTimeout() {}, setInterval() {},
    fetch: async url => {
      calls++;
      if (url === '/api/auth/session') return { ok: true, json: async () => ({ accessToken: 'test-token' }) };
      await pending;
      return { ok: true, json: async () => ({ conversation_id: 'server-conversation', mapping: {} }) };
    },
  });
  vm.runInContext(source, asyncContext);
  asyncContext.requestTimestamps('server-conversation', 'assistant-1');
  asyncContext.requestTimestamps('server-conversation', 'assistant-1');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  asyncContext.window.location.pathname = '/c/different-conversation';
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(asyncContext.getCache().mapping, null);
});

test('loads timestamps for a new conversation in user-only mode', async () => {
  let calls = 0;
  const asyncContext = vm.createContext({
    window: { location: { pathname: '/c/server-conversation' }, addEventListener() {} },
    localStorage: { getItem() { return null; } },
    document: { body: {}, querySelectorAll() { return []; } },
    MutationObserver: class { observe() {} }, setTimeout() {}, setInterval() {},
    fetch: async url => {
      calls++;
      if (url === '/api/auth/session') return { ok: true, json: async () => ({ accessToken: 'test-token' }) };
      return { ok: true, json: async () => ({ conversation_id: 'server-conversation', mapping: {
        'user-1': { id: 'user-1', message: { id: 'user-1', author: { role: 'user' }, create_time: 100 } }
      } }) };
    },
  });
  vm.runInContext(source, asyncContext);
  asyncContext.requestTimestamps('server-conversation', 'user-1');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.equal(asyncContext.getCache().mapping['user-1'].message.create_time, 100);
});

test('rejects mismatched owner, ambiguous turn, wrong message and wrong role', () => {
  for (const options of [
    { ownerId: 'local-chatgpt:other' },
    { duplicateTurn: true },
    { conflictingSnapshot: true },
    { unitId: 'different-message' },
    { role: 'assistant' },
    { entryId: 'local-chatgpt:' },
    { entryId: 'another-server-conversation' },
  ]) {
    const result = inspect(options);
    assert.equal(result.userTimestamp, null, JSON.stringify(options));
    assert.equal(result.assistantTimestamp, null, JSON.stringify(options));
  }
});

test('rejects results if the URL changes while inspecting the turn', () => {
  const result = inspect({ navigateDuringInspection: true });
  assert.equal(result.userTimestamp, null);
  assert.equal(result.assistantTimestamp, null);
});

test('does not display assistant timestamp when local user timestamp is missing', () => {
  const result = inspect({ userTime: null });
  assert.equal(result.userTimestamp, null);
  assert.equal(result.assistantTimestamp, null);
});

'use strict';

const el = id => document.getElementById(id);
const chat = el('messages'), promptBox = el('prompt'), send = el('send'), stop = el('stop');
let session = crypto.randomUUID();
let editing = null, chatModel, choosing = false;
let model, controller, key = '', history = [], attempt = 0;

function node(tag, value, cls) {
  const n = document.createElement(tag);
  if (value != null) n.textContent = value;
  if (cls) n.className = cls;
  return n;
}

function copyButton(value) {
  const button = node('button', 'Copy');
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(icon.namespaceURI, 'use');
  use.setAttribute('href', '#copy');
  icon.append(use);
  button.prepend(icon);
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      button.lastChild.textContent = 'Copied';
    } catch {
      button.lastChild.textContent = 'Select text to copy';
    }
    setTimeout(() => { button.lastChild.textContent = 'Copy'; }, 1800);
  };
  return button;
}

// Render code and emphasis without parsing model output as HTML or loading remote URLs.
function prose(parent, text) {
  const inline = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
  text.split(inline).forEach((part, i) => {
    if (i % 2 === 0) parent.append(part);
    else if (part.startsWith('`')) parent.append(node('code', part.slice(1, -1)));
    else parent.append(node('strong', part.slice(2, -2)));
  });
}

function render(parent, text) {
  parent.replaceChildren();
  const fences = /^```([^\n]*)\n([\s\S]*?)^```[ \t]*(?=\n|$)/gm;
  let at = 0;
  for (const match of text.matchAll(fences)) {
    prose(parent, text.slice(at, match.index));
    const bar = node('div', null, 'codebar');
    bar.append(node('span', match[1].trim() || 'Code'), copyButton(match[2]));
    const code = node('pre', match[2].replace(/\n$/, ''));
    bar.dir = code.dir = 'ltr';
    parent.append(bar, code);
    at = match.index + match[0].length;
  }
  prose(parent, text.slice(at));
}

function notify(text = '', retry) {
  const box = el('notice');
  box.hidden = !text;
  box.textContent = text;
  if (retry) {
    const button = node('button', 'Retry');
    button.onclick = retry;
    box.append(button);
  }
}

function controls() {
  const busy = Boolean(controller);
  send.hidden = busy;
  stop.hidden = !busy;
  send.disabled = switching || !model || !promptBox.value.trim();
  el('model').disabled = (!model && !choosing) || busy;
  el('effort').disabled = busy;
  el('connect').disabled = switching || !model;
  el('editing').hidden = !editing || busy;
  for (const b of chat.querySelectorAll('.change')) b.disabled = busy || !!editing;
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  headers['X-Lemoncake-Session'] = session;
  if (key) headers.Authorization = 'Bearer ' + key;
  const response = await fetch(path, { ...options, headers, cache: 'no-store', redirect: 'error' });
  if (response.status === 401) {
    key = '';
    el('authError').textContent = el('auth').open ? 'Check your key and try again.' : '';
    if (!el('auth').open) el('auth').showModal();
    throw new Error('Enter the API key to connect.');
  }
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    const error = new Error(detail?.error?.message || 'Server error ' + response.status);
    error.status = response.status;
    error.code = detail?.error?.code;
    throw error;
  }
  return response;
}

async function connect() {
  notify();
  try {
    const info = await (await api('/v1/models')).json();
    const health = await (await api('/health')).json();
    const next = info.data[0];
    model = next;
    choosing = !next && health.status === 'select_model';
    if (choosing) {
      el('auth').close();
      el('modelName').textContent = 'Choose model';
      el('model').title = 'Choose a model to start chatting';
      el('model').classList.remove('connected');
      el('privacy').textContent = 'Local chat · Choose a model to start';
      if (!models.open) openModels();
      return;
    }
    if (chatModel && chatModel !== next.id) {
      const draft = promptBox.value;
      reset();
      promptBox.value = draft;
    }
    chatModel = next.id;
    el('modelName').textContent = model.id;
    el('model').classList.add('connected');
    el('model').title = model.context_length.toLocaleString() + ' tokens for input and output';
    el('effort').value = health.effort || 'low';
    el('privacy').textContent = health.delta
      ? 'Local · Experimental KV repair · Temporary disk storage'
      : health.persistent
      ? 'Runs on this computer · Conversation cache saved on disk'
      : 'Runs on this computer · Chat stays in memory';
    el('auth').close();
    promptBox.focus({ preventScroll: true });
    if (location.hash === '#models' && !models.open) openModels();
  } catch (e) {
    model = null;
    el('modelName').textContent = el('auth').open ? 'Locked' : 'Offline';
    el('model').classList.remove('connected');
    notify(el('auth').open ? e.message : 'Cannot reach Lemoncake. Check the server and try again.', connect);
  } finally {
    controls();
  }
}

// Downloads run on the local server. Keep following a job even with its dialog closed.
const models = el('models');
let catalog, pollTimer, loading = false, switching = false, retryUntil = 0;

function modelError(message = '', retry = false) {
  el('modelError').textContent = message;
  el('modelError').hidden = !message;
  el('modelRetry').hidden = !retry;
}

function showModels() {
  el('confirmModel').hidden = true;
  el('modelList').hidden = false;
  el('modelList').scrollTop = 0;
  models.scrollTop = 0;
}

function confirmModel(item, action) {
  if (loading || switching) return;
  const download = action === 'download';
  const panel = el('confirmModel');
  el('modelList').hidden = el('modelJob').hidden = true;
  modelError();
  panel.hidden = false;
  panel.querySelector('h3').textContent = (download ? 'Download ' : 'Switch to ') + (item.title || item.id) + '?';
  el('modelDetails').textContent = download
    ? 'Lemoncake will download about ' + item.download_gb + ' GB from Hugging Face and install the model on this computer. ' +
      (item.required_disk_gb ? 'Allow ' + item.required_disk_gb + ' GB of free disk space during setup.'
                             : 'The installer will check how much space is still needed.')
    : (catalog.active ? 'Lemoncake will unload ' + catalog.active + ' and load ' : 'Lemoncake will load ') +
      item.id + ' for all clients on this server. ' +
      'The new model needs at least ' + item.min_ram_gb + ' GB of available memory.';
  el('modelImpact').textContent = download
    ? 'You can keep chatting during installation. The active model will stay the same.'
    : 'A successful switch starts a new chat. Your unsent draft will stay here.';
  el('flashLicense').hidden = !download || item.id !== 'qwen3.8-flash-next';
  el('modelConfirm').textContent = download ? 'Download' : 'Switch model';
  el('modelConfirm').onclick = () => {
    showModels();
    manage(action, item.id);
  };
  el('modelBack').onclick = () => {
    showModels();
    renderModels();
    const previous = Array.from(el('modelList').children).find(row => row.dataset.model === item.id);
    previous?.querySelector('button')?.focus();
  };
  models.scrollTop = 0;
  el('modelBack').focus();
}

function modelProgress(job) {
  const active = job?.state === 'running';
  const download = active && job.action === 'download';
  el('modelJob').hidden = !job || job.state === 'error';
  el('cancelDownload').hidden = !download;
  const progress = el('modelJob').querySelector('progress');
  progress.hidden = !download;
  const task = el('modelTask');
  task.hidden = !active && (!job || models.open || task.hidden);
  if (!job) return;
  let label = download ? job.model + ' · ' + job.message : job.message;
  if (download) {
    progress.removeAttribute('value');
    if (Number.isFinite(job.bytes) && job.total_bytes > 0) {
      progress.max = job.total_bytes;
      progress.value = job.bytes;
      label += ' · ' + Math.min(100, Math.floor(job.bytes * 100 / job.total_bytes)) + '%';
    }
    el('cancelDownload').onclick = () => manage('cancel', job.model);
  }
  el('modelStatus').textContent = label;
  task.textContent = job.state === 'error' ? 'View model error' : label;
}

function modelCard(item) {
  if (!/^https:\/\/huggingface\.co\/Lemonbuds\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(item.card)) return null;
  const link = node('a', item.external ? 'Model card' : item.title || item.id);
  link.href = item.card;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.title = 'View ' + item.id + ' on Hugging Face';
  return link;
}

// Guidance from the linked model cards. Keep resource estimates in the live catalogue.
const modelNotes = {
  'lemon-drop-30b': {
    pro: 'A good 3-bit choice for Apple silicon and PCs with AVX2.',
    con: 'Needs more memory and disk space than Zest or Twist.'
  },
  'lemon-zest-30b': {
    pro: 'Compact option for chatting in multiple languages.',
    con: 'Some optimizations require a newer Intel or AMD CPU.'
  },
  'lemon-twist-30b': {
    pro: 'Optimized for English writing and code.',
    con: 'For multilingual chat, consider Zest instead.'
  },
  'lemonglimmer-hebrew-30b-gguf': {
    subtitle: 'GGUF · External model',
    pro: 'Compact 30B model calibrated with Hebrew text.',
    con: 'Requires a separate llama.cpp setup outside Lemoncake.'
  },
  'qwen4-35b': {
    subtitle: 'Default model',
    pro: 'Saves RAM by keeping part of the model on disk.',
    con: 'A slow drive can delay replies.'
  },
  'inkling-2-mini': {
    pro: 'Small download for everyday chat and short drafts.',
    con: 'Can lose track of the plot in longer stories.'
  },
  'qwen3.8-27b': {
    subtitle: 'Ternary Bonsai',
    pro: 'Smallest download and lowest disk usage in the list.',
    con: 'Needs more free RAM than Qwen4.'
  },
  'muse-glimmer-30b': {
    pro: 'Chooses 3-bit or 4-bit weights for your hardware.',
    con: 'The 4-bit version uses more memory than the 3-bit Lemons.'
  },
  'qwen3.8-flash-next': {
    pro: 'Runs a 126B model by keeping most of it on an SSD.',
    con: 'Largest download in the list. Needs a fast drive.'
  }
};

function renderModels() {
  const { active, available_ram_gb, free_disk_gb, job } = catalog;
  const running = job?.state === 'running';
  el('resources').textContent = free_disk_gb + ' GB free on disk · ' + available_ram_gb + ' GB available RAM';
  modelError(job?.state === 'error' ? job.message : '');
  modelProgress(job);
  const list = el('modelList');
  const scroll = list.scrollTop;
  list.replaceChildren();
  const lemon = m => m.id.startsWith('lemon-') || m.external;
  const rank = m => m.external ? 3 : (lemon(m) ? 0 : 4) + (m.id === active ? 0 : m.installed ? 1 : 2);
  const grouped = catalog.models.some(lemon);
  let group;
  for (const item of [...catalog.models].sort((a, b) => rank(a) - rank(b))) {
    const label = lemon(item) ? 'Lemonbuds' : 'Other models';
    if (grouped && label !== group) {
      group = label;
      const heading = node('h3', label, 'modelGroup');
      if (lemon(item)) heading.prepend(document.querySelector('header .brand svg').cloneNode(true));
      list.append(heading);
    }
    const current = item.id === active;
    const row = node('section', null, current ? 'current' : '');
    row.dataset.model = item.id;
    const info = node('div', null, 'modelHeading');
    const title = node(grouped ? 'h4' : 'h3', item.title || item.id);
    title.id = 'model-' + item.id;
    title.title = item.id;
    const notes = modelNotes[item.id];
    info.append(title, node('p', notes?.subtitle || item.description));
    row.append(info);
    if (notes) {
      const comparison = node('dl', null, 'modelNotes');
      comparison.append(node('dt', 'Pro', 'pro'), node('dd', notes.pro),
                        node('dt', 'Con', 'con'), node('dd', notes.con));
      row.append(comparison);
    }
    const card = modelCard(item);
    if (item.external) {
      if (card) row.append(card);
      list.append(row);
      continue;
    }
    if (card) title.replaceChildren(card);
    const details = item.installed ? 'Installed' : item.download_gb + ' GB download';
    row.append(node('p', details + ' · ' + item.disk_gb + ' GB disk · ' + item.min_ram_gb + ' GB free RAM', 'sizes'));
    if (current) {
      row.append(node('span', 'Active'));
    } else if (running && job.model === item.id) {
      row.append(node('span', job.action === 'switch' ? 'Switching…' : 'Installing…'));
    } else {
      const noRoom = !item.installed && free_disk_gb < item.required_disk_gb;
      if (noRoom) row.append(node('p', 'Setup needs ' + item.required_disk_gb + ' GB free.', 'warning'));
      const button = node('button', item.installed ? 'Switch' : 'Download');
      button.setAttribute('aria-describedby', title.id);
      button.disabled = running || noRoom;
      button.dataset.action = item.installed ? 'switch' : 'download';
      button.onclick = () => confirmModel(item, button.dataset.action);
      row.append(button);
    }
    list.append(row);
  }
  list.scrollTop = scroll;
}

async function manage(action, id) {
  if (loading) return;
  clearTimeout(pollTimer);
  loading = true;
  modelError();
  if (action === 'switch') {
    switching = true;
    retryUntil = Date.now() + 180000;
    modelProgress({ state: 'running', action, model: id, message: 'Switching to ' + id + '…' });
    controls();
  }
  if (action === 'download') {
    modelProgress({ state: 'running', action, model: id, message: 'Preparing the download…' });
  }
  el('cancelDownload').disabled = true;
  try {
    const options = action ? {
      method: 'POST', headers: { 'X-Lemoncake-Manage': '1' },
      body: JSON.stringify({ action, model: id })
    } : {};
    catalog = await (await api('/local/models', options)).json();
    const { job, active } = catalog;
    const running = job?.state === 'running';
    const wasSwitching = switching;
    switching = running && job.action === 'switch';
    if (switching && !retryUntil) retryUntil = Date.now() + 180000;
    if (!switching) retryUntil = 0;
    renderModels();
    if (running) pollTimer = setTimeout(manage, 1200);
    if (!switching && !controller && active !== (model?.id ?? null)) {
      await connect();
      if (!active) {
        if (!models.open) openModels();
      } else if (model?.id === active) {
        if (models.open) models.close();
        notify('Switched to ' + active + '. New chat started.');
      } else modelError('Could not reconnect to the new model.', true);
    } else if (wasSwitching && !switching && job?.state === 'error') {
      if (!models.open) notify(job.message);
    }
  } catch (e) {
    // A model switch restarts the server. Only repeat the status check, never the POST.
    if (switching && Date.now() < retryUntil && (e instanceof TypeError || e.status >= 502)) {
      pollTimer = setTimeout(manage, 1200);
      return;
    }
    switching = false;
    retryUntil = 0;
    modelProgress(null);
    modelError(e instanceof TypeError ? 'Could not reach the local server.' : e.message, true);
    if (!models.open && !el('auth').open) notify('Could not check the model. Open the model picker to retry.');
  } finally {
    loading = false;
    el('cancelDownload').disabled = false;
    controls();
  }
}

function openModels() {
  if (location.hash === '#models') window.history.replaceState(null, '', location.pathname + location.search);
  showModels();
  if (!models.open) models.showModal();
  if (!catalog) el('resources').textContent = 'Checking local models…';
  manage();
}
el('model').onclick = el('modelTask').onclick = openModels;
el('modelRetry').onclick = () => manage();
models.querySelector('.x').onclick = () => models.close();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && (model || choosing) && !controller && !models.open && !el('auth').open) manage();
});

function settings() {
  const list = el('settings');
  list.replaceChildren();
  const add = (label, value, copy = true) => {
    const row = node('dd', value);
    if (copy) row.append(copyButton(value));
    list.append(node('dt', label), row);
  };
  add('Base URL', location.origin + '/v1');
  add('Model ID', model.id);
  add('API key', key ? 'Use your LEMONCAKE_KEY' : 'local', !key);
  add('Input + output limit', model.context_length.toString());
  if (location.hostname !== '[::1]') {
    add('Preview Grok Build settings in Terminal',
        './lemoncake connect grok --model ' + model.id + ' --port ' + (location.port || '80') +
        ' --context ' + model.context_length);
  }
  el('grok').textContent = 'Your agent controls file access and tool execution. Review its permissions before use.';
  el('connection').showModal();
}

async function* chunks(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error('The stream ended before the response was complete.');
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') return;
        const data = JSON.parse(payload);
        if (data.error) throw new Error(data.error.message);
        yield data;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function reset() {
  session = crypto.randomUUID();
  editing = null;
  attempt++;
  if (controller) controller.abort();
  controller = null;
  history = [];
  chat.replaceChildren();
  document.body.classList.remove('active');
  promptBox.value = '';
  notify();
  controls();
  promptBox.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  if (!model && !el('auth').open) connect();
}

async function submit() {
  if (controller || switching || !model || !promptBox.value.trim()) return;
  const generation = ++attempt;
  const question = promptBox.value;
  const user = node('article', question, 'user');
  const answer = node('article', null, 'reply');
  const thought = node('details'), reasoning = node('div'), content = node('div');
  const pending = node('div', 'Reading your message…', 'pending');
  const meta = node('div', null, 'meta');
  user.dir = reasoning.dir = content.dir = 'auto';
  thought.hidden = true;
  thought.append(node('summary', 'Reasoning'), reasoning);
  answer.append(document.querySelector('header .brand').cloneNode(true), thought, content, pending, meta);
  chat.append(user, answer);
  document.body.classList.add('active');
  notify();
  promptBox.value = '';
  controller = new AbortController();
  controls();
  window.scrollTo(0, document.body.scrollHeight);
  const change = editing;
  const index = change ? change.index : history.length;
  const messages = [...history.slice(0, index), { role: 'user', content: question }];
  let text = '', finish, usage;
  try {
    const response = await api('/v1/chat/completions', {
      method: 'POST', signal: controller.signal,
      body: JSON.stringify({ model: model.id, messages, stream: true, stream_options: { include_usage: true },
                             reasoning_effort: el('effort').value })
    });
    for await (const item of chunks(response)) {
      if (generation !== attempt) return;
      const follow = document.documentElement.scrollHeight - window.innerHeight - window.scrollY < 120;
      const choice = item.choices[0];
      if (item.usage) usage = item.usage;
      if (!choice) continue;
      if (choice.finish_reason) finish = choice.finish_reason;
      const delta = choice.delta;
      if (delta.reasoning_content) {
        thought.hidden = false;
        pending.textContent = 'Thinking…';
        reasoning.append(delta.reasoning_content);
      }
      if (delta.content) {
        pending.hidden = true;
        text += delta.content;
        content.append(delta.content);
      }
      if (follow) window.scrollTo(0, document.body.scrollHeight);
    }
    if (!finish) throw new Error('The server did not finish the response.');
    if (finish === 'length') throw new Error('The answer reached its token limit. Try a shorter prompt or lower reasoning.');
    if (!text.trim()) throw new Error('The model returned no visible answer.');
    if (change) {
      // Keep the old conversation intact until the replacement succeeds.
      while (change.user.nextSibling && change.user.nextSibling !== user) change.user.nextSibling.remove();
      change.user.remove();
      if (!promptBox.value) promptBox.value = change.draft;
      editing = null;
    }
    history = [...messages, { role: 'assistant', content: text }];
    const revise = node('button', 'Edit prompt', 'change');
    revise.onclick = () => {
      editing = { index, user, draft: promptBox.value };
      promptBox.value = question;
      notify();
      controls();
      promptBox.focus();
    };
    meta.append(revise);
    const repair = usage?.prompt_tokens_details?.delta;
    if (repair) {
      const reused = usage.prompt_tokens_details.cached_tokens;
      const note = repair.approximate ? ' · approximate' : repair.reason ? ' · ' + repair.reason : '';
      meta.append(node('span', reused.toLocaleString() + ' reused · ' +
                       repair.refreshed_tokens.toLocaleString() + ' refreshed' + note));
    }
    if (usage) meta.append(node('span', usage.total_tokens.toLocaleString() + ' / ' +
                                      model.context_length.toLocaleString() + ' tokens'));
  } catch (e) {
    if (generation !== attempt) return;
    if (e.code === 'model_not_found' || e.code === 'model_not_loaded' || e.code === 'model_switching') {
      user.remove();
      answer.remove();
      if (!promptBox.value) promptBox.value = question;
      if (e.code === 'model_switching') {
        switching = true;
        retryUntil = Date.now() + 180000;
        modelProgress({ state: 'running', action: 'switch', message: 'The server is switching models…' });
        pollTimer = setTimeout(manage, 1200);
        return;
      }
      await connect();
      if (model) notify('The active model changed. Review your draft before sending.');
      return;
    }
    const stopped = e.name === 'AbortError';
    const message = stopped ? 'Stopped' : e.message;
    if (change) {
      user.remove();
      answer.remove();
      if (!promptBox.value) promptBox.value = question;
      notify(message + ' · Original conversation kept');
      return;
    }
    meta.append(node('span', message + ' · Turn left out of history'));
    const edit = node('button', 'Edit prompt');
    edit.onclick = () => {
      if (!promptBox.value) promptBox.value = question;
      else promptBox.value += '\n\n' + question;
      controls();
      promptBox.focus();
    };
    meta.append(edit);
    if (!stopped && !el('auth').open) notify(message, connect);
  } finally {
    if (generation === attempt) {
      pending.remove();
      if (text) {
        render(content, text);
        meta.prepend(copyButton(text));
      }
      controller = null;
      controls();
      if (!el('auth').open) promptBox.focus({ preventScroll: true });
    }
  }
}

el('composer').onsubmit = e => { e.preventDefault(); submit(); };
promptBox.oninput = controls;
promptBox.onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submit();
  }
};
el('new').onclick = reset;
el('cancelEdit').onclick = () => {
  promptBox.value = editing.draft;
  editing = null;
  notify();
  controls();
  promptBox.focus();
};
stop.onclick = () => controller?.abort();
el('connect').onclick = settings;
el('connection').querySelector('.x').onclick = () => el('connection').close();
el('unlock').onsubmit = e => {
  e.preventDefault();
  key = el('key').value;
  el('key').value = '';
  connect();
};
for (const button of document.querySelectorAll('#ideas button')) {
  button.onclick = () => {
    promptBox.value = button.dataset.prompt + '\n\n' + promptBox.value;
    promptBox.focus();
    controls();
  };
}
connect();

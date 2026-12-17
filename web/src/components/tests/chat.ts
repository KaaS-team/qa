// The Tests page chat in the browser: suggested-test cards, the conversation, the draft and its diff, and approve.
// Text only goes in through textContent, never as HTML. The API is read only, so approving hands over the file.
import { getJson } from '../../lib/api.ts';
import { approveLabel, canApprove, compileCommand, draftPath, forget, WITHHELD, type Chat, type Draft, type Suggestion } from './view.ts';

const $ = <T extends HTMLElement>(sel: string): T | null => document.querySelector<T>(sel);
const el = (tag: string, cls?: string, text?: string): HTMLElement => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const root = $('[data-tests-chat]');
if (root) start(root);

function start(root: HTMLElement): void {
  const cards = $('[data-cards]');
  const log = $('[data-log]');
  const form = $<HTMLFormElement>('[data-say]');
  const input = $<HTMLTextAreaElement>('[data-say-text]');
  const idInput = $<HTMLInputElement>('[data-id]');
  const diff = $('[data-diff]');
  const label = $('[data-approve-label]');
  const approve = $<HTMLButtonElement>('[data-approve]');
  const reset = $<HTMLButtonElement>('[data-reset]');
  const done = $('[data-done]');
  const secrets = $('[data-secrets]');
  if (!cards || !log || !form || !input || !idInput || !diff || !label || !approve || !reset || !done || !secrets) return;

  let chat: Chat = { from: '', id: '', messages: [] };
  let draft: Draft | undefined;
  let url: string | undefined;

  const say = (who: 'you' | 'qa', text: string, cls = '') => {
    const b = el('li', `msg ${who} ${cls}`.trim());
    b.append(el('span', 'who', who === 'you' ? 'You' : 'Agentic QA'), el('p', '', text));
    log.append(b);
    log.scrollTop = log.scrollHeight;
  };

  async function refresh(): Promise<void> {
    const r = await getJson<{ draft: Draft }>(draftPath(chat));
    if (!r.ok) {
      say('qa', `No draft: ${r.message}`, 'err');
      return;
    }
    const d = r.data.draft;
    const { chat: kept, dropped } = forget(chat, d.withheld);
    if (dropped) {
      // Only the message just sent can be new, so the last bubble from the person held the secret: hide its text.
      const held = [...log.querySelectorAll<HTMLElement>('.msg.you')].pop();
      held?.classList.add('held');
      const p = held?.querySelector('p');
      if (p) p.textContent = WITHHELD;
    }
    chat = kept;
    draft = d;
    const last = d.reply[d.reply.length - 1];
    if (last) say('qa', last);
    show(d);
  }

  function show(d: Draft): void {
    diff.replaceChildren(
      ...d.diff.map((l) => {
        const row = el('span', `row ${l.op === '+' ? 'add' : l.op === '-' ? 'del' : 'same'}`);
        row.append(el('span', 'op', l.op), el('span', 'tx', l.text || ' '));
        return row;
      }),
    );
    label.textContent = approveLabel(d);
    approve.disabled = !canApprove(d);
    secrets.replaceChildren(...d.secrets.map((s) => el('li', 'ref', s)));
    secrets.hidden = d.secrets.length === 0;
    done.hidden = true;
    if (idInput.value.trim() === '') idInput.placeholder = d.id || 'from the title';
  }

  function pick(s: Suggestion): void {
    chat = { from: s.id, id: idInput.value, messages: [] };
    log.replaceChildren();
    say('you', `Suggested test: ${s.title}`);
    void refresh();
  }

  void getJson<{ suggestions: Suggestion[] }>('tests/suggestions').then((r) => {
    cards.replaceChildren();
    if (!r.ok || r.data.suggestions.length === 0) {
      cards.append(el('li', 'none', r.ok ? 'Every feature in the knowledge graph has a test. Describe a new one in the chat.' : 'No suggestions: the dashboard did not answer. Describe a test in the chat.'));
      return;
    }
    for (const s of r.data.suggestions) {
      const li = el('li');
      const b = el('button', 'card');
      b.setAttribute('type', 'button');
      b.append(el('strong', '', s.title), el('span', 'why', s.why));
      if (s.secret_ref) b.append(el('span', 'ref', `Signs in with secret ${s.secret_ref}`));
      b.addEventListener('click', () => pick(s));
      li.append(b);
      cards.append(li);
    }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    say('you', text);
    chat = { ...chat, id: idInput.value, messages: [...chat.messages, text] };
    void refresh();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), form.requestSubmit());
  });
  idInput.addEventListener('change', () => {
    chat = { ...chat, id: idInput.value };
    if (chat.from || chat.messages.length) void refresh();
  });
  reset.addEventListener('click', () => {
    chat = { from: '', id: '', messages: [] };
    draft = undefined;
    idInput.value = '';
    log.replaceChildren();
    diff.replaceChildren();
    label.textContent = 'Pick a suggested test or describe one.';
    approve.disabled = true;
    secrets.hidden = true;
    done.hidden = true;
  });
  approve.addEventListener('click', () => {
    if (!draft || !canApprove(draft)) return;
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(new Blob([draft.markdown], { type: 'text/markdown' }));
    const a = done.querySelector<HTMLAnchorElement>('[data-download]');
    const cmd = done.querySelector<HTMLElement>('[data-cmd]');
    const path = done.querySelector<HTMLElement>('[data-path]');
    if (a) (a.href = url), (a.download = draft.path.split('/').pop() ?? 'test.qa.md');
    if (cmd) cmd.textContent = compileCommand(draft);
    if (path) path.textContent = draft.path;
    done.hidden = false;
    say('qa', `Approved. Save it as ${draft.path}, then compile it to a Playwright spec.`);
  });
  root.dataset.ready = '1';
}

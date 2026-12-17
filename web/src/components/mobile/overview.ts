/**
 * The Mobile page: pick or add a build, pick a device that can run it, copy the command that starts the run, and open
 * a run to watch it. Reads GET /api/v1/mobile. The API is read only, so a build picked here stays in this browser;
 * the page hashes it locally and shows the copy command that puts it in the workspace.
 */
import { getJson } from '../../lib/api.ts';
import { $, chip, h, when } from './dom.ts';
import { devicesFor, formatBytes, pickBuild, platformLabel, runCommands, runHref, runLabel, sha256Hex, type Build, type Device, type Overview } from './model.ts';

const state: { data: Overview; build?: Build; device?: Device; local: Build[] } = { data: { builds: [], devices: [], runs: [] }, local: [] };

function renderBuilds(): void {
  const list = $('mb-builds');
  const all = [...state.local, ...state.data.builds];
  list.replaceChildren(
    ...all.map((b) => {
      const id = `mb-build-${b.local ? 'local-' : ''}${b.name}`;
      const input = h('input', { type: 'radio', name: 'mb-build', id, value: b.path, checked: state.build?.path === b.path && !!state.build.local === !!b.local }) as HTMLInputElement;
      input.addEventListener('change', () => {
        state.build = b;
        if (state.device && state.device.platform !== b.platform) state.device = undefined;
        render();
      });
      const meta = [platformLabel(b.platform), formatBytes(b.bytes), b.local ? 'picked in this browser' : when(b.modified)].filter(Boolean).join(' · ');
      return h(
        'li',
        {},
        h('label', { class: 'mb-option', for: id }, input, h('span', { class: 'mb-name' }, b.name), h('span', { class: 'mb-meta' }, meta), b.sha256 ? h('code', { class: 'mb-hash' }, `sha256 ${b.sha256.slice(0, 16)}`) : null),
      );
    }),
  );
  $('mb-builds-empty').hidden = all.length > 0;
}

function renderDevices(): void {
  const select = $('mb-device') as HTMLSelectElement;
  const fit = devicesFor(state.data.devices, state.build);
  const placeholder = h('option', { value: '' }, fit.length ? 'Choose a device' : state.data.devices.length ? 'No device for this build' : 'No devices listed');
  select.replaceChildren(
    placeholder,
    ...fit.map((d) => h('option', { value: d.id, selected: state.device?.id === d.id }, `${d.name} (${platformLabel(d.platform)} ${d.kind})`)),
  );
  select.disabled = fit.length === 0;
  $('mb-devices-empty').hidden = state.data.devices.length > 0;
}

function renderCommand(): void {
  const tests = ($('mb-tests') as HTMLInputElement).value;
  const { lines, missing } = runCommands({ build: state.build, device: state.device, tests });
  const out = $('mb-command');
  const copy = $('mb-copy') as HTMLButtonElement;
  out.textContent = lines.length ? lines.join('\n') : `Pick ${missing.join(' and ')} to get the command.`;
  out.classList.toggle('mb-pending', lines.length === 0);
  copy.disabled = lines.length === 0;
}

function renderRuns(): void {
  const body = $('mb-runs');
  body.replaceChildren(
    ...state.data.runs.map((r) => {
      const l = runLabel(r);
      return h(
        'tr',
        {},
        h('td', {}, h('a', { href: runHref(r.id) }, r.id)),
        h('td', {}, r.target),
        h('td', {}, chip(l.label, l.tone)),
        h('td', {}, `${r.passed}/${r.total}`),
        h('td', {}, when(r.started_at)),
      );
    }),
  );
  $('mb-runs-wrap').hidden = state.data.runs.length === 0;
  $('mb-runs-empty').hidden = state.data.runs.length > 0;
}

function render(): void {
  renderBuilds();
  renderDevices();
  renderCommand();
  renderRuns();
}

async function addFile(file: File): Promise<void> {
  const note = $('mb-pick-note');
  const b = pickBuild(file);
  if ('error' in b) {
    note.textContent = b.error;
    note.classList.add('mb-bad');
    return;
  }
  note.classList.remove('mb-bad');
  note.textContent = `Hashing ${file.name}…`;
  try {
    b.sha256 = await sha256Hex(await file.arrayBuffer());
  } catch {
    // Hashing is a convenience for matching the copy later; a browser that cannot is still fine.
  }
  state.local = [b, ...state.local.filter((x) => x.name !== b.name)];
  state.build = b;
  if (state.device && state.device.platform !== b.platform) state.device = undefined;
  note.textContent = `${file.name} stays in this browser. Run the first line below to put it in the workspace.`;
  render();
}

async function main(): Promise<void> {
  const input = $('mb-file') as HTMLInputElement;
  input.addEventListener('change', () => input.files?.[0] && void addFile(input.files[0]));
  const drop = $('mb-drop');
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('mb-over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('mb-over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('mb-over');
    const f = e.dataTransfer?.files?.[0];
    if (f) void addFile(f);
  });
  ($('mb-device') as HTMLSelectElement).addEventListener('change', (e) => {
    const id = (e.target as HTMLSelectElement).value;
    state.device = state.data.devices.find((d) => d.id === id);
    renderCommand();
  });
  $('mb-tests').addEventListener('input', renderCommand);
  $('mb-copy').addEventListener('click', async () => {
    const text = $('mb-command').textContent ?? '';
    const btn = $('mb-copy');
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copied';
    } catch {
      btn.textContent = 'Select and copy';
    }
    setTimeout(() => (btn.textContent = 'Copy'), 1600);
  });

  const res = await getJson<Overview>('mobile');
  const status = $('mb-status');
  if (res.ok) {
    state.data = { builds: res.data.builds ?? [], devices: res.data.devices ?? [], runs: res.data.runs ?? [] };
    status.hidden = true;
  } else {
    status.textContent = `${res.message} Builds and devices from the workspace will show once it does.`;
    status.hidden = false;
  }
  render();
}

void main();

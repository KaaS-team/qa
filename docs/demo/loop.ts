/**
 * The agent loop against a fixture app with a seeded bug. It plays the coding agent's side over the
 * MCP protocol and prints every call and reply. Needs Chromium, so it is not part of `npm run check`.
 * Run: node docs/demo/loop.ts
 * The model is the rule-based ScriptedModelClient, so the run makes no model calls.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setRunDeps, waitForRun } from '../../src/mcp/jobs.ts';
import { handleMessage } from '../../src/mcp/protocol.ts';
import { scopesFor } from '../../src/mcp/server.ts';
import { setWorkspace } from '../../src/mcp/workspace.ts';
import { launchDriver } from '../../src/runner/playwright-driver.ts';
import { ScriptedModelClient, contactScript } from '../../tests/fixtures/scripted-model.ts';

const here = new URL('.', import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), 'kaas-demo-'));
const appDir = join(work, 'app');
cpSync(join(here, 'app'), appDir, { recursive: true });
mkdirSync(join(work, 'qa'));
cpSync(join(here, 'qa'), join(work, 'qa'), { recursive: true });
setWorkspace(work);
setRunDeps({ model: () => new ScriptedModelClient(contactScript), launch: launchDriver });

const server = createServer((req, res) => {
  const p = (req.url ?? '/').split('?')[0]!;
  try {
    res.setHeader('content-type', 'text/html; charset=utf-8').end(readFileSync(join(appDir, p === '/' ? 'index.html' : p.replace(/\.\./g, ''))));
  } catch {
    res.statusCode = 404;
    res.end('not found');
  }
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
// The port changes on every run. Print a fixed name so the transcript reads the same each time.
const shown = (s: string) => s.replaceAll(url, 'http://localhost:4173');

const session = { scopes: scopesFor('write') };
let id = 0;
async function tool(name: string, args: Record<string, unknown>): Promise<any> {
  console.log(`\n> ${name} ${shown(JSON.stringify(args))}`);
  const r = (await handleMessage({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }, session)) as any;
  const text: string = r.result.content[0].text;
  console.log(shown(text));
  return JSON.parse(text);
}

console.log('## Step 1: the agent says done. kaas-qa checks.');
const first = await tool('runs-start', { url });
await waitForRun(first.id);
const failed = await tool('runs-get', { run_id: first.id });
await tool('evidence-get', { run_id: first.id, test_id: 'contact-form' });
await tool('issues-list', { status: 'open' });

console.log('\n## Step 2: the agent reads what broke and fixes the app.');
const file = join(appDir, 'contact.html');
const before = readFileSync(file, 'utf8');
const after = before.replace("getElementById('msg').value", "getElementById('name').value");
writeFileSync(file, after);
console.log("edit docs/demo/app/contact.html: the thank you line read the Message field, now it reads the Your name field");
console.log(`- r.textContent = 'Thanks, ' + document.getElementById('msg').value;\n+ r.textContent = 'Thanks, ' + document.getElementById('name').value;`);

console.log('\n## Step 3: the agent reruns what failed.');
const second = await tool('runs-rerun', { run_id: failed.id });
await waitForRun(second.id);
await tool('runs-get', { run_id: second.id });
await tool('issues-list', { status: 'fixed' });
server.close();
setRunDeps(undefined);

/** The runner Driver for Android and iOS, over the tools of the mobile-mcp server. */
import { redactText } from '../redact/index.ts';
import {
  LocatorError, type Action, type Capture, type Driver, type Locator, type PageAction, type Snapshot, type SnapshotElement,
} from '../runner/types.ts';
import { McpStdioClient, textOf, type ToolCallResult } from './driver-client.ts';

/** The calls the driver makes. A McpStdioClient satisfies it; tests may pass their own. */
export interface ToolCaller {
  call(name: string, args: Record<string, unknown>): Promise<ToolCallResult>;
  close(): void;
}

export interface MobileDriverOptions {
  device: string;
  /** Installed before the first step when set: a .apk, .ipa or .app path. */
  app?: string;
  /** Package name or bundle id, launched before the first step when set. */
  appId?: string;
}

interface Raw {
  type?: string;
  text?: string;
  label?: string;
  name?: string;
  value?: string;
  identifier?: string;
  focused?: boolean;
  coordinates?: { x: number; y: number; width: number; height: number };
}

interface Item {
  ref: string;
  role: string;
  name: string;
  value?: string;
  id?: string;
  x: number;
  y: number;
}

const SECURE = /secure|password/i;

/** The elements mobile-mcp lists: a JSON array somewhere in the text of its answer. */
export function parseElements(text: string): Raw[] {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end < start) return [];
  try {
    const v = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(v) ? (v as Raw[]) : [];
  } catch {
    return [];
  }
}

const roleOf = (type = ''): string => {
  const t = type.replace(/^XCUIElementType|^android\.widget\./i, '').toLowerCase();
  if (/button/.test(t)) return 'button';
  if (/securetextfield|edittext|textfield|textview|searchfield/.test(t) && !/^textview$/.test(t)) return 'textbox';
  if (/switch|checkbox/.test(t)) return 'checkbox';
  if (/statictext|textview/.test(t)) return 'text';
  if (/image/.test(t)) return 'image';
  return t || 'element';
};

export class MobileDriver implements Driver {
  private items: Item[] = [];
  private started = false;
  private readonly client: ToolCaller;
  private readonly o: MobileDriverOptions;

  constructor(client: ToolCaller, o: MobileDriverOptions) {
    this.client = client;
    this.o = o;
  }

  private async tool(name: string, args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return this.client.call(name, { device: this.o.device, ...args });
  }

  /** Installs and launches the app, once. */
  private async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    if (this.o.app) await this.tool('mobile_install_app', { path: this.o.app });
    if (this.o.appId) await this.tool('mobile_launch_app', { packageName: this.o.appId });
  }

  private async load(): Promise<Item[]> {
    await this.start();
    const raw = parseElements(textOf(await this.tool('mobile_list_elements_on_screen')));
    this.items = [];
    for (const r of raw) {
      const name = (r.label || r.text || r.name || '').trim();
      const c = r.coordinates;
      if (!c || (!name && !r.identifier)) continue;
      const secure = SECURE.test(r.type ?? '');
      this.items.push({
        ref: `e${this.items.length + 1}`,
        role: roleOf(r.type),
        name,
        // A secure field never shows its value, so a typed password never reaches the model or the evidence.
        ...(r.value && !secure ? { value: r.value } : {}),
        ...(r.identifier ? { id: r.identifier } : {}),
        x: Math.round(c.x + c.width / 2),
        y: Math.round(c.y + c.height / 2),
      });
    }
    return this.items;
  }

  async snapshot(): Promise<Snapshot> {
    const items = await this.load();
    const elements: SnapshotElement[] = items.map((i) => ({ ref: i.ref, role: i.role, name: i.name, ...(i.value ? { value: i.value } : {}) }));
    return { url: `mobile://${this.o.appId ?? this.o.device}`, title: this.o.appId ?? 'mobile app', elements };
  }

  private byRef(ref: string): Item {
    const i = this.items.find((x) => x.ref === ref);
    if (!i) throw new Error(`No element ${ref} on the screen. Pick a ref from the latest snapshot.`);
    return i;
  }

  private locatorOf(i: Item): Locator {
    if (i.id) return { kind: 'testid', id: i.id };
    if (i.role === 'text' || !i.name) return { kind: 'text', text: i.name };
    return { kind: 'role', role: i.role, name: i.name };
  }

  private async tap(i: Item): Promise<void> {
    await this.tool('mobile_click_on_screen_at_coordinates', { x: i.x, y: i.y });
  }

  private async type(i: Item, value: string, submit = false): Promise<void> {
    await this.tap(i);
    await this.tool('mobile_type_keys', { text: value, submit });
  }

  async perform(action: Exclude<Action, { action: 'done' }>): Promise<PageAction> {
    switch (action.action) {
      case 'goto':
        // A path is an app id to launch, or a URL or deep link to open.
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(action.path)) await this.tool('mobile_open_url', { url: action.path });
        else await this.tool('mobile_launch_app', { packageName: action.path });
        return { action: 'goto', path: action.path };
      case 'expect_url':
        throw new Error('A mobile app has no URL. Use expect_visible or expect_text.');
      case 'select':
        throw new Error('select is not supported on mobile. Click the field, then click the option.');
      default:
    }
    await this.start();
    const i = this.byRef(action.ref);
    const locator = this.locatorOf(i);
    switch (action.action) {
      case 'click':
      case 'check':
      case 'uncheck':
        await this.tap(i);
        return { action: action.action, locator };
      case 'fill':
        await this.type(i, action.value);
        return { action: 'fill', locator, value: action.value };
      case 'press':
        await this.press(action.key);
        return { action: 'press', locator, key: action.key };
      case 'expect_visible':
        return { action: 'expect_visible', locator };
      case 'expect_text':
        if (!`${i.name} ${i.value ?? ''}`.includes(action.text)) throw new Error(`The element shows "${i.name}", not "${action.text}".`);
        return { action: 'expect_text', locator, text: action.text };
    }
  }

  private async press(key: string): Promise<void> {
    const k = key.toUpperCase();
    if (k === 'ENTER' || k === 'RETURN') await this.tool('mobile_type_keys', { text: '', submit: true });
    else await this.tool('mobile_press_button', { button: k });
  }

  private find(l: Locator, items: Item[]): Item {
    const hits = items.filter((i) => {
      switch (l.kind) {
        case 'testid': return i.id === l.id;
        case 'role': return i.role === l.role && (l.name === undefined || i.name === l.name);
        case 'label': case 'placeholder': case 'text': return i.name === l.text;
      }
    });
    if (hits.length !== 1) throw new LocatorError(`${JSON.stringify(l)} matched ${hits.length} elements.`);
    return hits[0] as Item;
  }

  async replay(action: PageAction): Promise<void> {
    if (action.action === 'goto') {
      await this.perform(action);
      return;
    }
    if (action.action === 'expect_url') throw new Error('A mobile app has no URL.');
    const i = this.find(action.locator, await this.load());
    switch (action.action) {
      case 'click': case 'check': case 'uncheck': await this.tap(i); return;
      case 'fill': await this.type(i, action.value); return;
      case 'select': throw new Error('select is not supported on mobile.');
      case 'press': await this.press(action.key); return;
      case 'expect_visible': return;
      case 'expect_text':
        if (!`${i.name} ${i.value ?? ''}`.includes(action.text)) throw new Error(`The element shows "${i.name}", not "${action.text}".`);
    }
  }

  async capture(): Promise<Capture> {
    const shot = await this.tool('mobile_take_screenshot');
    const img = shot.content.find((c) => c.type === 'image' && c.data);
    if (!img?.data) throw new Error('mobile-mcp returned no screenshot.');
    const items = this.items.length ? this.items : await this.load();
    const dom = items.map((i) => `${i.role}: ${redactText(i.name)}${i.value ? ` = ${redactText(i.value)}` : ''}`).join('\n');
    return { screenshot: new Uint8Array(Buffer.from(img.data, 'base64')), dom, masked: [] };
  }

  async close(): Promise<void> {
    this.client.close();
  }
}

/** Starts mobile-mcp from its binary, initializes it and returns a driver for one device. */
export async function launchMobileDriver(bin: string, o: MobileDriverOptions): Promise<MobileDriver> {
  const client = new McpStdioClient(bin);
  try {
    await client.initialize();
  } catch (e) {
    client.close();
    throw e;
  }
  return new MobileDriver(client, o);
}

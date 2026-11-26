/** An in-memory Driver over a fixed list of elements, so the gate needs no browser. */
import type { Action, Driver, RecordedAction, Snapshot, SnapshotElement } from '../../src/runner/types.ts';

export class FakeDriver implements Driver {
  readonly performed: Action[] = [];
  closed = false;
  private readonly elements: SnapshotElement[];
  private readonly failOn: Set<string>;

  constructor(elements: SnapshotElement[], failOn: string[] = []) {
    this.elements = elements;
    this.failOn = new Set(failOn);
  }

  async snapshot(): Promise<Snapshot> {
    return { url: 'http://fake.test/', title: 'Fake', elements: this.elements };
  }

  async perform(a: Exclude<Action, { action: 'done' }>): Promise<RecordedAction> {
    if (this.failOn.has(a.action)) throw new Error(`The action timed out on ${a.action}.`);
    this.performed.push(a);
    if (a.action === 'goto') return { action: 'goto', path: a.path };
    if (a.action === 'expect_url') return { action: 'expect_url', contains: a.contains };
    const el = this.elements.find((e) => e.ref === a.ref);
    if (!el) throw new Error(`There is no element ${a.ref} on the page.`);
    const locator = { kind: 'role' as const, role: el.role, name: el.name };
    switch (a.action) {
      case 'fill': case 'select': return { action: a.action, locator, value: a.value };
      case 'press': return { action: 'press', locator, key: a.key };
      case 'expect_text': return { action: 'expect_text', locator, text: a.text };
      default: return { action: a.action, locator };
    }
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

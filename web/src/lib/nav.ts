/**
 * Nav discovery. Each folder in src/pages/ is one nav item; its index.astro exports `nav` with a label, an order and
 * an icon from the vendored ui/Icon set. The shell globs those modules and hands them here, so a new page appears in
 * the sidebar by existing, and nothing lists pages by hand.
 */
export interface NavMeta {
  /** The sidebar label, in sentence case. */
  label: string;
  /** Lower comes first. Ties sort by label. */
  order: number;
  /** A name from web/src/vendor/kaas/ui/Icon.astro. */
  icon: string;
}

export interface NavItem extends NavMeta {
  folder: string;
  href: string;
  on: boolean;
}

/** `../../pages/runs/index.astro` names folder `runs`; anything not one folder deep is not a nav page. */
export function folderOf(path: string): string | undefined {
  const m = /(?:^|\/)pages\/([^/]+)\/index\.astro$/.exec(path);
  const folder = m?.[1];
  return folder && !folder.startsWith('_') && !folder.startsWith('[') ? folder : undefined;
}

function check(path: string, nav: unknown): NavMeta {
  const n = nav as Partial<NavMeta> | undefined;
  if (!n || typeof n !== 'object') throw new Error(`${path} must export const nav = { label, order, icon }`);
  if (typeof n.label !== 'string' || !n.label.trim()) throw new Error(`${path}: nav.label must be a non-empty string`);
  if (typeof n.order !== 'number' || !Number.isFinite(n.order)) throw new Error(`${path}: nav.order must be a number`);
  if (typeof n.icon !== 'string' || !n.icon) throw new Error(`${path}: nav.icon must name a ui/Icon icon`);
  return { label: n.label, order: n.order, icon: n.icon };
}

/** The sidebar items, sorted, with the one holding `pathname` marked on. Throws on a page with no valid `nav`. */
export function discoverNav(modules: Record<string, { nav?: unknown }>, pathname = '/'): NavItem[] {
  const items: NavItem[] = [];
  for (const [path, mod] of Object.entries(modules)) {
    const folder = folderOf(path);
    if (!folder) continue;
    const meta = check(path, mod.nav);
    const href = `/${folder}/`;
    items.push({ ...meta, folder, href, on: pathname === href || pathname.startsWith(href) });
  }
  return items.sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
}

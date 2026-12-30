/**
 * Stack profile: what the project is built on, read from its own files.
 *
 * Nothing is executed and nothing is guessed. Every fact names the file it came
 * from, and says whether its version is installed (from a lockfile or a
 * component's own header) or only a declared range.
 */

import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { StackFact } from '@call-copilot/contracts';

type Draft = Omit<StackFact, 'factId'>;

const MAX_LOCKFILE_BYTES = 30 * 1024 * 1024;
/** Keeps the profile small enough to send with every question. */
const MAX_FACTS = 400;

/** Development tools worth knowing about; the rest is noise in a call. */
const NOTABLE_DEV =
  /^(typescript|vite|webpack|rollup|esbuild|turbo|jest|vitest|cypress|@playwright\/test|eslint|storybook|@wordpress\/scripts|phpunit\/phpunit|phpstan\/phpstan)$/;

const KIND_ORDER: readonly StackFact['kind'][] = [
  'platform',
  'runtime',
  'application',
  'theme',
  'plugin',
  'dependency',
];

/** Names and versions are shown to the model, so keep them to one short line. */
function clean(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 100);
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function stringEntries(value: unknown): [string, string][] {
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
}

/** `Key: value` from a WordPress file header, which must sit in the first 8 KB. */
function header(text: string, key: string): string | undefined {
  const match = new RegExp(`^[ \\t/*#@]*${key}:(.*)$`, 'mi').exec(text.slice(0, 8192));
  const value = match?.[1]?.replace(/\*\/.*$/, '').trim();
  return value ? clean(value) : undefined;
}

export class StackCollector {
  readonly #root: string;
  readonly #drafts: Draft[] = [];
  /** Facts left out by the size limit, set by `facts()`. Callers must report it. */
  omitted = 0;

  constructor(root: string) {
    this.#root = root;
  }

  /** Offer every indexed file; only manifests and component headers are used. */
  visit(path: string, text: string): void {
    const slash = path.lastIndexOf('/');
    const directory = slash === -1 ? '' : path.slice(0, slash);
    const name = path.slice(slash + 1);

    if (name === 'package.json') this.#npm(path, directory, text);
    else if (name === 'composer.json') this.#composer(path, directory, text);
    else if (name === 'requirements.txt') this.#requirements(path, text);
    else if (name === 'style.css') this.#theme(path, text);
    else if (name.endsWith('.php')) this.#plugin(path, text);
    if (path === 'vip-config/vip-config.php') {
      this.#add({ kind: 'platform', name: 'WordPress VIP', exact: false, path });
    }
  }

  facts(): StackFact[] {
    const seen = new Set<string>();
    const depth = (d: Draft): number => d.path.split('/').length;
    const unique = this.#drafts
      .sort(
        (a, b) =>
          KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
          depth(a) - depth(b) ||
          (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
          (a.name < b.name ? -1 : 1),
      )
      .filter((d) => {
        const key = `${d.kind}\0${d.name}\0${d.version ?? ''}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    this.omitted = Math.max(0, unique.length - MAX_FACTS);
    return unique.slice(0, MAX_FACTS).map((d, i) => ({ factId: `T${i + 1}`, ...d }));
  }

  #add(draft: Draft): void {
    const version = draft.version ? clean(draft.version) : '';
    const { version: _, ...rest } = draft;
    this.#drafts.push({ ...rest, name: clean(draft.name), ...(version ? { version } : {}) });
  }

  #npm(path: string, directory: string, text: string): void {
    const manifest = parseObject(text);
    if (!manifest) return;
    const wanted = [
      ...stringEntries(manifest['dependencies']),
      ...stringEntries(manifest['devDependencies']).filter(([n]) => NOTABLE_DEV.test(n)),
    ];
    for (const [name, version] of stringEntries(manifest['engines'])) {
      this.#add({ kind: 'runtime', name, version, exact: false, path });
    }
    if (wanted.length === 0) return;

    const lock = this.#lockfile(directory, 'package-lock.json');
    const packages = lock?.['packages'] as Record<string, { version?: unknown }> | undefined;
    this.#dependencies(path, wanted, (name) => packages?.[`node_modules/${name}`]?.version);
  }

  #composer(path: string, directory: string, text: string): void {
    const manifest = parseObject(text);
    if (!manifest) return;
    const wanted: [string, string][] = [];
    for (const [name, version] of [
      ...stringEntries(manifest['require']),
      ...stringEntries(manifest['require-dev']).filter(([n]) => NOTABLE_DEV.test(n)),
    ]) {
      if (name === 'php') this.#add({ kind: 'runtime', name: 'PHP', version, exact: false, path });
      else if (name.includes('/')) wanted.push([name, version]);
    }
    if (wanted.length === 0) return;

    const lock = this.#lockfile(directory, 'composer.lock');
    const installed = new Map<string, unknown>();
    for (const group of [lock?.['packages'], lock?.['packages-dev']]) {
      if (!Array.isArray(group)) continue;
      for (const entry of group as { name?: unknown; version?: unknown }[]) {
        if (typeof entry?.name === 'string') installed.set(entry.name, entry.version);
      }
    }
    this.#dependencies(path, wanted, (name) => installed.get(name));
  }

  #dependencies(
    path: string,
    wanted: readonly [string, string][],
    installed: (name: string) => unknown,
  ): void {
    for (const [name, declared] of wanted) {
      const version = installed(name);
      this.#add(
        typeof version === 'string'
          ? { kind: 'dependency', name, version, exact: true, path }
          : {
              kind: 'dependency',
              name,
              version: declared,
              exact: /^v?\d+\.\d+\.\d+$/.test(declared), // a pin, not a range
              path,
            },
      );
    }
  }

  #requirements(path: string, text: string): void {
    for (const line of text.split('\n')) {
      const match = /^([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*((?:[=<>~!]=?|===)\s*[^;#\s]+)?/.exec(
        line.trim(),
      );
      if (!match) continue;
      const declared = match[2]?.replace(/\s+/g, '');
      const pinned = declared?.startsWith('==') === true && !declared.includes('*');
      this.#add({
        kind: 'dependency',
        name: match[1] as string,
        ...(declared ? { version: pinned ? declared.replace(/^=+/, '') : declared } : {}),
        exact: pinned,
        path,
      });
    }
  }

  #plugin(path: string, text: string): void {
    const name = header(text, 'Plugin Name');
    if (!name) return;
    this.#component('plugin', path, name, text);
  }

  #theme(path: string, text: string): void {
    const name = header(text, 'Theme Name');
    if (!name) return;
    this.#component('theme', path, name, text);
    // What the theme needs says what the site must be running.
    const wordpress = header(text, 'Requires at least');
    const php = header(text, 'Requires PHP');
    if (wordpress) {
      this.#add({
        kind: 'platform',
        name: 'WordPress',
        version: `>=${wordpress}`,
        exact: false,
        path,
      });
    }
    if (php) this.#add({ kind: 'runtime', name: 'PHP', version: `>=${php}`, exact: false, path });
  }

  #component(kind: 'plugin' | 'theme', path: string, name: string, text: string): void {
    const version = header(text, 'Version');
    this.#add({ kind, name, ...(version ? { version } : {}), exact: version !== undefined, path });
  }

  #lockfile(directory: string, name: string): Record<string, unknown> | undefined {
    const path = join(this.#root, directory, name);
    try {
      const stat = lstatSync(path);
      // A link could point outside the repository, so it is not followed.
      if (!stat.isFile() || stat.size > MAX_LOCKFILE_BYTES) return undefined;
      return parseObject(readFileSync(path, 'utf8'));
    } catch {
      return undefined;
    }
  }
}

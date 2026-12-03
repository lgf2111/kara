import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// The workflows cannot run here, so this pins what they promise. The repo has
// no YAML parser to import, and the files use a small subset of YAML, so the
// reader below handles exactly that subset: block maps and lists, flow lists,
// quoted and plain scalars, and `|` / `>` block scalars. A construct it
// misreads shows up as a failed assertion.

/** @typedef {any} Node */

/** @type {Line} */
const END = { indent: -1, text: '', raw: '', skip: false };

/**
 * @typedef {object} Line
 * @property {number} indent
 * @property {string} text
 * @property {string} raw
 * @property {boolean} skip Blank or comment-only.
 */

/** @param {string} value @returns {Node} */
function scalar(value) {
  let v = value.trim();
  const quote = v.charAt(0);
  if (quote === '"' || quote === "'") {
    return v.slice(1, v.lastIndexOf(quote));
  }
  v = v.replace(/\s+#.*$/u, '');
  if (v === '{}') return {};
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v.startsWith('[') && v.endsWith(']')) {
    return v
      .slice(1, -1)
      .split(',')
      .map((item) => scalar(item))
      .filter((item) => item !== '');
  }
  return v;
}

/** @param {string} text @returns {Node} */
function parseYaml(text) {
  /** @type {Line[]} */
  const lines = text.split('\n').map((raw) => {
    const trimmed = raw.trim();
    return {
      indent: raw.length - raw.trimStart().length,
      text: trimmed,
      raw,
      skip: trimmed === '' || trimmed.startsWith('#'),
    };
  });

  /** Past the end reads as a line at indent -1, which closes every block. */
  const at = (/** @type {number} */ i) => lines[i] ?? END;

  /** @param {number} i */
  const skipTo = (i) => {
    while (i < lines.length && at(i).skip) i += 1;
    return i;
  };

  /**
   * @param {number} start
   * @param {number} parentIndent
   * @param {string} style
   * @returns {[string, number]}
   */
  const blockScalar = (start, parentIndent, style) => {
    let i = start;
    /** @type {Line[]} */
    const body = [];
    while (i < lines.length && (at(i).raw.trim() === '' || at(i).indent > parentIndent)) {
      body.push(at(i));
      i += 1;
    }
    const filled = body.filter((line) => line.raw.trim() !== '');
    const strip = Math.min(...filled.map((line) => line.indent));
    const rows = body.map((line) => line.raw.slice(strip));
    while (rows.at(-1)?.trim() === '') rows.pop();
    const joined = style.startsWith('>') ? rows.map((r) => r.trim()).join(' ') : rows.join('\n');
    return [joined, i];
  };

  /** @param {number} start @returns {[Node, number]} */
  const block = (start) => {
    const first = skipTo(start);
    const indent = at(first).indent;
    if (at(first).text === '-' || at(first).text.startsWith('- ')) {
      /** @type {Node[]} */
      const items = [];
      let i = first;
      while (i < lines.length && (at(i).skip || at(i).indent >= indent)) {
        i = skipTo(i);
        if (i >= lines.length || at(i).indent < indent) break;
        const content = at(i).text.slice(2);
        if (/^[^\s'"#[{][^:]*:(\s|$)/u.test(content)) {
          lines[i] = { ...at(i), indent: indent + 2, text: content };
          const [item, next] = block(i);
          items.push(item);
          i = next;
        } else {
          items.push(scalar(content));
          i += 1;
        }
      }
      return [items, i];
    }
    /** @type {Record<string, Node>} */
    const map = {};
    let i = first;
    while (i < lines.length) {
      i = skipTo(i);
      if (i >= lines.length || at(i).indent !== indent) break;
      const match = /^([^:]+?):(?:\s+(.*))?$/u.exec(at(i).text);
      if (match === null) break;
      const key = match[1] ?? '';
      const value = (match[2] ?? '').replace(/^#.*$/u, '');
      i += 1;
      if (/^[|>]/u.test(value)) {
        [map[key], i] = blockScalar(i, indent, value);
      } else if (value !== '') {
        map[key] = scalar(value);
      } else {
        const next = skipTo(i);
        const nested =
          next < lines.length &&
          (at(next).indent > indent ||
            (at(next).indent === indent && at(next).text.startsWith('- ')));
        if (nested) {
          [map[key], i] = block(next);
        } else {
          map[key] = null;
        }
      }
    }
    return [map, i];
  };

  return block(0)[0];
}

/** @param {string} name @returns {{ text: string, doc: Node }} */
function workflow(name) {
  const text = readFileSync(
    fileURLToPath(new URL(`../../.github/workflows/${name}`, import.meta.url)),
    'utf8',
  );
  return { text, doc: parseYaml(text) };
}

/**
 * @param {Node} job
 * @param {string} uses
 * @returns {Node}
 */
function step(job, uses) {
  const found = job.steps.find((/** @type {Node} */ s) => String(s.uses ?? '').startsWith(uses));
  expect(found, `a step that uses ${uses}`).toBeDefined();
  return found;
}

const publishRolling = workflow('publish-stable.yml');
const release = workflow('release.yml');
const build = workflow('build-stable.yml');
const ci = workflow('ci.yml');

describe('rolling release', () => {
  const { doc, text } = publishRolling;

  it('starts when ci completes on main, and nothing else starts it', () => {
    expect(Object.keys(doc.on)).toEqual(['workflow_run']);
    expect(doc.on.workflow_run.workflows).toEqual(['ci']);
    expect(doc.on.workflow_run.types).toEqual(['completed']);
    expect(doc.on.workflow_run.branches).toEqual(['main']);
  });

  it('names a workflow that exists under that name', () => {
    expect(ci.doc.name).toBe('ci');
  });

  it('builds only a successful push to main, from this repository, at the exact commit', () => {
    const condition = String(doc.jobs.build.if);

    expect(condition).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(condition).toContain("github.event.workflow_run.event == 'push'");
    expect(condition).toContain("github.event.workflow_run.head_branch == 'main'");
    expect(condition).toContain(
      'github.event.workflow_run.head_repository.full_name == github.repository',
    );
    expect(condition).toContain("github.repository == 'lgf2111/kara'");
    expect(doc.jobs.build.uses).toBe('./.github/workflows/build-stable.yml');
    expect(doc.jobs.build.with.ref).toBe('${{ github.event.workflow_run.head_sha }}');
  });

  it('publishes the zip to this repository under the fixed tag, as the latest release', () => {
    const publish = step(doc.jobs.publish, 'softprops/action-gh-release').with;

    expect(publish.repository).toBeUndefined();
    expect(publish.token).toBeUndefined();
    expect(publish.tag_name).toBe('stable');
    expect(publish.name).toBe('Kara for Chrome (latest build)');
    expect(publish.files).toBe('kara-stable.zip');
    expect(publish.make_latest).toBe(true);
    expect(publish.prerelease).toBe(false);
    expect(publish.overwrite_files).toBe(true);
  });

  it('says which commit and day the zip came from', () => {
    expect(text).toContain('SOURCE_SHA');
    expect(text).toContain('SOURCE_TIME');
    expect(text).toContain('https://kara.leeguanfeng.com/extension/');
  });

  it('never has two publishes at once, and the newer one wins', () => {
    expect(doc.concurrency['cancel-in-progress']).toBe(true);
    expect(String(doc.concurrency.group)).toContain("'publish-stable'");
  });

  it('holds the least permission it can, and never reads source in the publishing job', () => {
    expect(doc.permissions).toEqual({ contents: 'read' });
    // Only the job that writes the release may write, and only contents.
    expect(doc.jobs.publish.permissions).toEqual({ contents: 'write' });
    expect(text.match(/:\s*write\b/gu)).toHaveLength(1);
    expect(JSON.stringify(doc.jobs.publish.steps)).not.toContain('actions/checkout');
  });

  it('uses no secret', () => {
    expect(text).not.toContain('secrets.');
  });
});

describe('tagged release', () => {
  const { doc } = release;

  it('still starts on a v* tag and on a manual run', () => {
    expect(doc.on.push.tags).toEqual(['v*']);
    expect(doc.on.workflow_dispatch.inputs.tag.required).toBe(true);
  });

  it('attaches both zips to the tag in this repository', () => {
    const publish = step(doc.jobs.publish, 'softprops/action-gh-release').with;

    expect(doc.jobs.build.uses).toBe('./.github/workflows/build-stable.yml');
    expect(publish.repository).toBeUndefined();
    expect(publish.token).toBeUndefined();
    expect(publish.tag_name).toBe('${{ inputs.tag || github.ref_name }}');
    expect(publish.files).toBe('kara-stable.zip\nkara-store.zip');
  });

  it('writes only the release, from a job that checks nothing out, with no secret', () => {
    expect(doc.permissions).toEqual({ contents: 'read' });
    expect(doc.jobs.publish.permissions).toEqual({ contents: 'write' });
    expect(JSON.stringify(doc.jobs.publish.steps)).not.toContain('actions/checkout');
    expect(release.text).not.toContain('secrets.');
  });
});

describe('shared stable build', () => {
  const { doc, text } = build;
  const steps = JSON.stringify(doc.jobs.build.steps);

  it('is callable, takes a commit, and holds no secret', () => {
    expect(doc.on.workflow_call.inputs.ref.type).toBe('string');
    expect(text).not.toContain('secrets.');
    expect(doc.permissions).toEqual({ contents: 'read' });
  });

  it('checks out the commit it is given', () => {
    expect(step(doc.jobs.build, 'actions/checkout').with.ref).toBe('${{ inputs.ref }}');
  });

  it('builds the stable edition and packs the zip the way the guide describes', () => {
    expect(steps).toContain('build:$edition');
    expect(steps).toContain('for edition in stable store');
    expect(steps).toContain('rm -rf test');
    expect(steps).toContain('INSTALL.txt');
    expect(steps).toContain('NOTICE');
    expect(steps).toContain('LICENSE');
    expect(steps).toContain('kara-$edition.zip');
    expect(step(doc.jobs.build, 'actions/upload-artifact').with.name).toBe('kara-stable');
  });
});

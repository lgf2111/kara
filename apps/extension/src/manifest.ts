/**
 * The manifest, built rather than written.
 *
 * A function because the debug page is served from localhost, which has no
 * business in a manifest anybody installs, and the stable edition carries no
 * Duet helper: the build decides.
 *
 * Nothing in here is loaded over the network, which is why there are no
 * `web_accessible_resources` and no remote origins anywhere: the weights, the
 * ONNX runtime, the worklets and the separation worker are all packed files
 * read from extension contexts, and `wasm-unsafe-eval` is the only thing the
 * default policy is missing.
 */

export type IconSize = '16' | '32' | '48' | '128';

export interface ManifestOptions {
  /**
   * Also match `http://localhost/*`, so the extension can be pointed at the
   * debug page in `test/`. Off for anything anyone would install.
   */
  readonly localhost?: boolean;
  /**
   * The distributed edition. It carries no Duet helper, so it must not ask for
   * loopback access either: a permission the code cannot use is one the user
   * has to trust for nothing.
   */
  readonly stable?: boolean;
  /**
   * The GitHub edition: a site rule ships inside as `site-rule.js`, granted
   * and running on its pages from install, with the hosts its audio is on.
   * The build script names the site; the Web Store edition has none.
   */
  readonly siteRule?: { readonly matches: readonly string[]; readonly hosts: readonly string[] };
  readonly version?: string;
}

export interface Manifest {
  readonly manifest_version: 3;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly minimum_chrome_version: string;
  readonly permissions: readonly string[];
  readonly optional_permissions: readonly string[];
  readonly host_permissions: readonly string[];
  readonly optional_host_permissions: readonly string[];
  readonly icons: Readonly<Record<IconSize, string>>;
  readonly action: {
    readonly default_title: string;
    /** The popup is the one window that exists with no video playing. */
    readonly default_popup: string;
    readonly default_icon: Readonly<Record<IconSize, string>>;
  };
  readonly background: { readonly service_worker: string; readonly type: 'module' };
  readonly content_scripts: readonly {
    readonly matches: readonly string[];
    readonly js: readonly string[];
    readonly run_at: string;
    readonly all_frames: boolean;
    readonly world?: 'MAIN';
  }[];
  readonly content_security_policy: { readonly extension_pages: string };
}

const LOCALHOST = 'http://localhost/*';
const DUET_HELPER = 'http://127.0.0.1/*';
/** The built-in rule's file, wrapped by `ruleScript` like a person's own. */
export const SITE_RULE = 'site-rule.js';

/**
 * Every site, asked for one at a time. Nothing is granted at install: a site
 * is added when the person turns Kara on for it from the popup, when a source
 * rule of theirs names it, or when they allow the host an audio address is on.
 */
const ANY_SITE = ['http://*/*', 'https://*/*'];

/**
 * The brand mark, at the four sizes Chrome asks for. 16 and 32 are snapped to
 * whole pixels by hand and 48 and 128 are the master scaled (see
 * `docs/brand/`): scaled down, the bars blur into one smudge at 16 px.
 */
const ICONS: Readonly<Record<IconSize, string>> = {
  '16': 'icons/icon16.png',
  '32': 'icons/icon32.png',
  '48': 'icons/icon48.png',
  '128': 'icons/icon128.png',
};

export function buildManifest(options: ManifestOptions = {}): Manifest {
  const localhost = options.localhost === true;
  const rule = options.siteRule;
  return {
    manifest_version: 3,
    name: 'Kara',
    version: options.version ?? '0.1.2',
    description:
      'Takes the vocal out of a video you are watching, using audio you provide: ' +
      'separated on this device, and played in step with the video.',
    // userScripts, for the person's own source rules, is 120. This needs a
    // WebGPU adapter with shader-f16, which is a later Chrome in practice.
    minimum_chrome_version: '120',
    // `scripting` puts the panel on the sites the person turned on, and
    // `activeTab` lets the popup put it on this tab once without a grant.
    permissions: ['offscreen', 'storage', 'downloads', 'scripting', 'activeTab'],
    // Asked for when the person saves their first source rule.
    optional_permissions: ['userScripts'],
    optional_host_permissions: ANY_SITE,
    host_permissions: [
      ...(localhost ? [LOCALHOST] : []),
      ...(options.stable === true ? [] : [DUET_HELPER]),
      ...(rule === undefined ? [] : [...rule.matches, ...rule.hosts]),
    ],
    icons: ICONS,
    action: {
      default_title: 'Kara',
      default_popup: 'popup.html',
      default_icon: ICONS,
    },
    background: { service_worker: 'background.js', type: 'module' },
    // None for real sites: those are registered at run time, for exactly the
    // sites the person allowed. The debug page is the one fixed match.
    content_scripts: [
      ...(localhost
        ? [{ matches: [LOCALHOST], js: ['content.js'], run_at: 'document_idle', all_frames: false }]
        : []),
      // The page's own world, like a person's rule: it asks the site as the page.
      ...(rule === undefined
        ? []
        : [{ matches: rule.matches, js: [SITE_RULE], run_at: 'document_start', all_frames: false, world: 'MAIN' as const }]),
    ],
    content_security_policy: {
      // 'wasm-unsafe-eval' is what lets the ONNX runtime compile its wasm.
      // Everything else is the Manifest V3 default, spelled out.
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
  };
}

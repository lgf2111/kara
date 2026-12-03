import { useEffect, useState } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@kara/ui/react/alert';
import { Badge } from '@kara/ui/react/badge';
import { Button } from '@kara/ui/react/button';
import { Input } from '@kara/ui/react/input';
import { Switch } from '@kara/ui/react/switch';
import { Textarea } from '@kara/ui/react/textarea';
import { ThemeToggle } from '@kara/ui/react/theme-toggle';

import {
  exportRules,
  MAX_CODE_LENGTH,
  normaliseRules,
  parsePatterns,
  readRules,
  syncRules,
  userScriptsReady,
  writeRules,
  type Rule,
} from '../rules.ts';
import {
  accessPattern,
  DEFAULT_HELPER_BASE,
  grantHost,
  helperPermission,
  parseHelperBase,
  testHelper,
  type HelperTest,
} from '../source.ts';
import { builtInSites } from '../sites.ts';
import { readSource, writeSource } from '../source-store.ts';

/**
 * The first-run page, and the "Audio source" page the popup opens later: how
 * the audio of a video gets into Kara. Two ways, either or both: the person's
 * own helper program (recommended), or their own source rules. With neither,
 * Kara asks for a file the person saved themselves.
 *
 * Opened as `?grant=<origin>`, it is instead the small window the panel's
 * Allow button opens, since a content script cannot ask for a permission.
 */

const GUIDES_URL = 'https://kara.leeguanfeng.com/';

const CARD = 'flex flex-col gap-3 rounded-lg border border-border bg-card p-4 text-card-foreground';
const CHOICE = 'flex min-h-11 cursor-pointer items-start gap-3';
const BOX = 'mt-1 size-5 shrink-0 accent-primary';

export const TEST_WORDS: Readonly<Record<HelperTest, string>> = {
  connected: 'Connected. Your helper answered.',
  unreachable: 'Not reachable. Is the helper running at this address?',
  invalid: 'That address is not allowed. Only this computer works: localhost, 127.0.0.1 or [::1].',
};

function Choice(props: {
  readonly id: string;
  readonly checked: boolean;
  readonly onChange: (on: boolean) => void;
  readonly title: string;
  readonly badge?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <label className={CHOICE} htmlFor={props.id}>
      <input
        id={props.id}
        type="checkbox"
        className={BOX}
        checked={props.checked}
        onChange={(event) => {
          props.onChange(event.currentTarget.checked);
        }}
      />
      <span className="flex flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2 text-base font-semibold">
          {props.title}
          {props.badge === undefined ? null : <Badge>{props.badge}</Badge>}
        </span>
        <span className="text-sm text-muted-foreground">{props.children}</span>
      </span>
    </label>
  );
}

function Copy(props: { readonly text: string; readonly label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      className="min-h-11"
      onClick={() => {
        navigator.clipboard.writeText(props.text).then(
          () => {
            setCopied(true);
          },
          () => undefined,
        );
      }}
    >
      {copied ? 'Copied' : props.label}
    </Button>
  );
}

function HelperSteps(props: {
  readonly base: string;
  readonly onBase: (base: string) => void;
}) {
  const [test, setTest] = useState<HelperTest | 'testing' | null>(null);
  const parsed = parseHelperBase(props.base);
  return (
    <div className="flex flex-col gap-4 border-t border-border pt-4">
      <p className="m-0 text-sm text-muted-foreground">
        A helper is a small program of your own that runs on this computer. Kara asks it{' '}
        <code>/health</code> to see that it is there, then <code>/audio?u=</code> with the page you
        are on. A helper may also answer <code>/stems?u=</code> with the vocal already separated,
        which saves this computer the work. It listens on this computer only.
      </p>
      <ol className="m-0 flex list-decimal flex-col gap-4 pl-5 text-sm">
        <li className="flex flex-col gap-2">
          <span>
            Get or write a helper. The{' '}
            <a href={GUIDES_URL} target="_blank" rel="noreferrer" className="underline">
              Kara website
            </a>{' '}
            has setup guides. What a helper downloads, and from where, is up to you.
          </span>
        </li>
        <li className="flex flex-col gap-2">
          <span>Your helper should accept requests from this extension only. Its address is:</span>
          <code className="rounded-lg border border-border bg-muted p-2 text-[13px] break-all">
            {location.origin}
          </code>
          <Copy text={location.origin} label="Copy this address" />
        </li>
        <li className="flex flex-col gap-2">
          <label htmlFor="helper-address">The address your helper listens on</label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="helper-address"
              className="min-h-11 flex-1 basis-56"
              value={props.base}
              spellCheck={false}
              aria-invalid={parsed === null}
              onChange={(event) => {
                props.onBase(event.currentTarget.value);
                setTest(null);
              }}
            />
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => {
                setTest('testing');
                testHelper(props.base).then(setTest, () => {
                  setTest('unreachable');
                });
              }}
            >
              Test
            </Button>
          </div>
          <p role="status" className="m-0 min-h-5 text-sm">
            {test === null ? '' : test === 'testing' ? 'Testing…' : TEST_WORDS[test]}
          </p>
          <span className="text-xs text-muted-foreground">
            A test needs the permission below, so press Save first if it says not reachable.
          </span>
        </li>
      </ol>
      <p className="m-0 text-sm text-muted-foreground">
        What happens to the data: the helper hands the audio to Kara on this computer, Kara
        separates it here, and nothing is sent to any server of ours.
      </p>
    </div>
  );
}

/** How to turn on user scripts, which only the person can do. */
function UserScriptSteps() {
  return (
    <Alert>
      <AlertTitle>Turn on user scripts for Kara</AlertTitle>
      <AlertDescription>
        <ol className="m-0 flex list-decimal flex-col gap-1 pl-5">
          <li>
            Open <code>chrome://extensions</code> (the button below does it).
          </li>
          <li>Find Kara and choose Details.</li>
          <li>
            Turn on <strong>Allow user scripts</strong>. On Chrome older than 138, turn on{' '}
            <strong>Developer mode</strong> at the top right instead.
          </li>
          <li>Come back here and press Check again.</li>
        </ol>
      </AlertDescription>
    </Alert>
  );
}

function newId(): string {
  return `rule-${crypto.randomUUID()}`;
}

/** A dropped or chosen file: code for the box, or an exported list to add. */
async function readRuleFile(file: File): Promise<{ code: string } | { rules: Rule[] }> {
  const text = await file.text();
  if (file.name.endsWith('.json')) {
    const parsed: unknown = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : [];
    return {
      rules: normaliseRules(
        list.map((item: unknown) =>
          typeof item === 'object' && item !== null ? { ...item, id: newId() } : item,
        ),
      ),
    };
  }
  return { code: text };
}

function Sources() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [ready, setReady] = useState<boolean | null>(null);
  const [name, setName] = useState('');
  const [patterns, setPatterns] = useState('');
  const [code, setCode] = useState('');
  const [note, setNote] = useState<string | null>(null);
  /** The rule the form is changing, or null when it adds a new one. */
  const [editing, setEditing] = useState<string | null>(null);

  function clearForm(): void {
    setEditing(null);
    setName('');
    setPatterns('');
    setCode('');
  }

  const check = () => {
    userScriptsReady().then(setReady, () => {
      setReady(false);
    });
  };
  useEffect(() => {
    readRules().then(setRules, () => undefined);
    check();
  }, []);

  async function store(next: Rule[]): Promise<void> {
    setRules(next);
    await writeRules(next);
    if (await userScriptsReady()) {
      await syncRules(next);
      setReady(true);
    } else {
      setReady(false);
    }
  }

  async function take(file: File | undefined): Promise<void> {
    if (file === undefined) {
      return;
    }
    try {
      const read = await readRuleFile(file);
      if ('code' in read) {
        setCode(read.code.slice(0, MAX_CODE_LENGTH));
      } else {
        await store([...rules, ...read.rules]);
        setNote(`Added ${String(read.rules.length)} rules from ${file.name}.`);
      }
    } catch {
      setNote('That file could not be read.');
    }
  }

  async function add(): Promise<void> {
    setNote(null);
    const parsed = parsePatterns(patterns);
    if ('bad' in parsed) {
      setNote(`"${parsed.bad}" is not a page pattern. Try one like https://video.example/*`);
      return;
    }
    if (name.trim() === '' || parsed.matches.length === 0 || code.trim() === '') {
      setNote('A rule needs a name, at least one page pattern, and its code.');
      return;
    }
    if (code.length > MAX_CODE_LENGTH) {
      setNote('That code is too long for a rule.');
      return;
    }
    // Asked on the first save, while this click still counts as a gesture.
    if (!(await chrome.permissions.request({ permissions: ['userScripts'] }))) {
      setNote('Rules need Chrome to allow user scripts for Kara.');
      return;
    }
    const old = rules.find((each) => each.id === editing);
    const rule: Rule = {
      id: old?.id ?? newId(),
      name: name.trim(),
      matches: parsed.matches,
      code,
      enabled: old?.enabled ?? true,
    };
    await store(old === undefined ? [...rules, rule] : rules.map((each) => (each.id === old.id ? rule : each)));
    clearForm();
    setNote(`Saved "${rule.name}".`);
  }

  return (
    <div className="flex flex-col gap-4 border-t border-border pt-4 text-sm">
      <Alert variant="destructive">
        <AlertTitle>Only add code you trust</AlertTitle>
        <AlertDescription>
          A rule&apos;s code runs inside the pages it matches, with the same reach as that page:
          it can read what you see there and act as you. Kara does not check or limit it. Use code
          you wrote or have read and understood, and keep the patterns as narrow as you can.
        </AlertDescription>
      </Alert>
      {ready === false ? (
        <>
          <UserScriptSteps />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => {
                void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
              }}
            >
              Open extension settings
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => {
                check();
                readRules().then(syncRules, () => undefined);
              }}
            >
              Check again
            </Button>
          </div>
        </>
      ) : null}

      {rules.length === 0 ? null : (
        <ul aria-label="Your rules" className="m-0 flex list-none flex-col gap-2 p-0">
          {rules.map((rule) => (
            <li key={rule.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3">
              <Switch
                aria-label={`Use ${rule.name}`}
                checked={rule.enabled}
                onCheckedChange={(on) => {
                  void store(rules.map((each) => (each.id === rule.id ? { ...each, enabled: on } : each)));
                }}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{rule.name}</span>
                <span className="truncate text-xs text-muted-foreground">{rule.matches.join(', ')}</span>
              </span>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                aria-label={`Edit ${rule.name}`}
                onClick={() => {
                  setEditing(rule.id);
                  setName(rule.name);
                  setPatterns(rule.matches.join('\n'));
                  setCode(rule.code);
                  setNote(null);
                  document.getElementById('rule-name')?.focus();
                }}
              >
                Edit
              </Button>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                aria-label={`Delete ${rule.name}`}
                onClick={() => {
                  if (editing === rule.id) {
                    clearForm();
                  }
                  void store(rules.filter((each) => each.id !== rule.id));
                }}
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
      {rules.length === 0 ? null : (
        <div>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              const url = URL.createObjectURL(new Blob([exportRules(rules)], { type: 'application/json' }));
              const link = document.createElement('a');
              link.href = url;
              link.download = 'kara-rules.json';
              link.click();
              setTimeout(() => {
                URL.revokeObjectURL(url);
              }, 1000);
            }}
          >
            Export rules
          </Button>
        </div>
      )}

      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-2 font-semibold">
          {editing === null ? 'Add a rule' : `Edit "${rules.find((each) => each.id === editing)?.name ?? ''}"`}
        </legend>
        <label htmlFor="rule-name">Name</label>
        <Input
          id="rule-name"
          className="min-h-11"
          value={name}
          onChange={(event) => {
            setName(event.currentTarget.value);
          }}
        />
        <label htmlFor="rule-patterns">Pages it is for, one pattern per line</label>
        <Textarea
          id="rule-patterns"
          rows={2}
          spellCheck={false}
          placeholder="https://video.example/watch*"
          value={patterns}
          onChange={(event) => {
            setPatterns(event.currentTarget.value);
          }}
        />
        <label htmlFor="rule-code">
          Its code. Paste it, or drop a .js file here. It calls{' '}
          <code>kara.report({'{'} url {'}'})</code> with the audio&apos;s address.
        </label>
        <Textarea
          id="rule-code"
          rows={8}
          spellCheck={false}
          className="font-mono text-[12.5px]"
          value={code}
          onChange={(event) => {
            setCode(event.currentTarget.value);
          }}
          onDragOver={(event) => {
            event.preventDefault();
          }}
          onDrop={(event) => {
            event.preventDefault();
            void take(event.dataTransfer.files[0]);
          }}
        />
        <label className="flex flex-col gap-1" htmlFor="rule-file">
          Or choose a file (a .js rule, or a .json export to add back)
          <input
            id="rule-file"
            type="file"
            accept=".js,.json,text/javascript,application/json"
            className="min-h-11"
            onChange={(event) => {
              void take(event.currentTarget.files?.[0]);
              event.currentTarget.value = '';
            }}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            className="min-h-11"
            onClick={() => {
              void add();
            }}
          >
            {editing === null ? 'Save rule' : 'Save changes'}
          </Button>
          {editing === null ? null : (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => {
                clearForm();
                setNote(null);
              }}
            >
              Cancel
            </Button>
          )}
        </div>
        <p role="status" className="m-0 min-h-5">
          {note ?? ''}
        </p>
      </fieldset>
    </div>
  );
}

/** The small window the panel opens to ask for one host. */
function Grant(props: { readonly origin: string }) {
  const [problem, setProblem] = useState<string | null>(null);
  const pattern = accessPattern(props.origin);
  const host = grantHost(props.origin);
  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 px-4 py-6">
      <h1 className="m-0 text-xl font-bold">Let Kara read audio from {host}?</h1>
      <p className="m-0 text-sm text-muted-foreground">
        The audio for this video is on {host} or one of its subdomains. Kara reads it from there and separates it on this
        computer. You can remove this in Chrome&apos;s extension settings.
      </p>
      {problem === null ? null : (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          className="min-h-11"
          onClick={() => {
            chrome.permissions.request({ origins: [pattern] }).then(
              (granted) => {
                if (granted) {
                  window.close();
                } else {
                  setProblem('Not allowed. Kara cannot play this audio without it.');
                }
              },
              () => {
                setProblem('Chrome would not grant that.');
              },
            );
          }}
        >
          Allow
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={() => {
            window.close();
          }}
        >
          Not now
        </Button>
      </div>
    </main>
  );
}

/** The origin a `?grant=` asks for, when it is a plain web origin. */
export function grantOrigin(search: string): string | null {
  const asked = new URLSearchParams(search).get('grant');
  try {
    const url = new URL(asked ?? '');
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === asked
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

const STEPS = [
  'Open any song video there.',
  'Click the Kara button in the toolbar. Pin it from the puzzle-piece menu so it stays in view.',
  'Press Start karaoke. The first time takes a moment while Kara separates the song, then the vocals drop out.',
  'Bring the vocals back a little, or change the key, to suit your voice.',
  'Press Save audio to keep the karaoke track as a WAV file.',
] as const;

/** A drawn browser with Kara open, so the steps have something to point at. */
function Mockup(props: { readonly host: string }) {
  const dot = 'grid size-5 shrink-0 place-items-center rounded-full bg-primary text-[11px] font-bold text-primary-foreground';
  return (
    <div aria-hidden="true" className="overflow-hidden rounded-lg border border-border bg-muted text-xs">
      <div className="flex items-center gap-2 border-b border-border bg-card px-3 py-2">
        <span className="h-6 flex-1 truncate rounded-full bg-muted px-3 leading-6 text-muted-foreground">
          {props.host}/watch?v=…
        </span>
        <span className={dot}>2</span>
        <img src="icons/icon32.png" alt="" className="size-6 rounded ring-2 ring-primary" />
      </div>
      <div className="relative flex min-h-56 gap-3 p-3">
        <div className="flex flex-1 flex-col gap-2">
          <div className="relative grid aspect-video place-items-center rounded-md bg-foreground/80">
            <span className="size-0 border-y-[10px] border-l-[16px] border-y-transparent border-l-background" />
            <span className={`${dot} absolute top-2 left-2`}>1</span>
          </div>
          <div className="h-3 w-3/4 rounded bg-foreground/15" />
          <div className="h-3 w-1/2 rounded bg-foreground/10" />
        </div>
        <div className="flex w-40 shrink-0 flex-col gap-2 rounded-md border border-border bg-card p-2 shadow-lg">
          <span className="font-semibold">Kara</span>
          <span className="flex items-center gap-1">
            <span className="flex-1 rounded-md bg-primary py-1.5 text-center font-medium text-primary-foreground">Start karaoke</span>
            <span className={dot}>3</span>
          </span>
          <span className="flex items-center gap-1">
            Vocals
            <span className="h-1.5 flex-1 rounded-full bg-muted">
              <span className="block h-full w-1/5 rounded-full bg-primary" />
            </span>
            <span className={dot}>4</span>
          </span>
          <span className="flex items-center gap-1">
            <span className="flex-1 rounded-md border border-border py-1 text-center">− Key 0 +</span>
          </span>
          <span className="flex items-center gap-1">
            <span className="flex-1 rounded-md border border-border py-1 text-center">Save audio</span>
            <span className={dot}>5</span>
          </span>
        </div>
      </div>
    </div>
  );
}

/** The GitHub edition already reads one site: say so, and show how to use it. */
function Ready(props: { readonly origin: string }) {
  const host = new URL(props.origin).host.replace(/^www\./u, '');
  return (
    <>
      <section className={CARD} aria-label="Ready">
        <h2 className="m-0 text-xl font-semibold">You&apos;re good to go</h2>
        <p className="m-0 text-muted-foreground">
          This copy of Kara already works on {host}. Nothing to set up.
        </p>
        <div>
          <Button size="lg" className="min-h-11" render={<a href={props.origin} target="_blank" rel="noreferrer" />}>
            Try any song on {host} now
          </Button>
        </div>
      </section>
      <section className={CARD} aria-labelledby="how-to">
        <h2 id="how-to" className="m-0 text-lg font-semibold">
          How it works
        </h2>
        <Mockup host={host} />
        <ol className="m-0 flex list-decimal flex-col gap-2 pl-5 text-sm">
          {STEPS.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </section>
    </>
  );
}

export function App() {
  const grant = grantOrigin(location.search);
  return grant === null ? <Setup /> : <Grant origin={grant} />;
}

function Setup() {
  const [helperOn, setHelperOn] = useState(true);
  const [rulesOn, setRulesOn] = useState(false);
  const [base, setBase] = useState(DEFAULT_HELPER_BASE);
  const [saved, setSaved] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    readSource().then(
      (setting) => {
        if (setting.done) {
          setHelperOn(setting.helper !== null);
          setBase(setting.helper ?? DEFAULT_HELPER_BASE);
        }
      },
      () => undefined,
    );
    readRules().then(
      (rules) => {
        setRulesOn(rules.length > 0);
      },
      () => undefined,
    );
  }, []);

  async function save(): Promise<void> {
    setSaved(null);
    setProblem(null);
    let helper: string | null = null;
    if (helperOn) {
      helper = parseHelperBase(base);
      if (helper === null) {
        setProblem(TEST_WORDS.invalid);
        return;
      }
      try {
        const granted = await chrome.permissions.request({ origins: [helperPermission(helper)] });
        if (!granted) {
          setProblem('Kara needs your permission to talk to the helper on this computer.');
          return;
        }
      } catch {
        setProblem('Chrome would not grant access to that address. Try 127.0.0.1 or localhost.');
        return;
      }
    }
    await writeSource({ done: true, helper });
    setSaved(
      helperOn
        ? 'Saved. Open a video and press Start karaoke.'
        : 'Saved. Kara will use your rules, or ask you for a file you saved yourself.',
    );
  }

  const builtIn = builtInSites()[0];
  const sources = (
    <>
      <p className="m-0 text-muted-foreground">
        Kara takes the vocal out of audio you provide. Choose how it gets that audio. You can
        change this any time from the Kara button in the toolbar, under Audio source.
      </p>

      <section className={CARD} aria-label="Local helper">
        <Choice
          id="choice-helper"
          checked={helperOn}
          onChange={setHelperOn}
          title="Local helper"
          badge="Recommended"
        >
          A small program you run on your own computer hands Kara the audio, and can do the
          separation too, so it is the smoothest way.
        </Choice>
        {helperOn ? <HelperSteps base={base} onBase={setBase} /> : null}
        {problem === null ? null : (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        )}
        {saved === null ? null : (
          <Alert role="status">
            <AlertDescription>{saved}</AlertDescription>
          </Alert>
        )}
        <div>
          <Button
            type="button"
            size="lg"
            className="min-h-11"
            onClick={() => {
              void save();
            }}
          >
            Save
          </Button>
        </div>
      </section>

      <section className={CARD} aria-label="My own sources">
        <Choice id="choice-rules" checked={rulesOn} onChange={setRulesOn} title="My own sources">
          Rules you write that tell Kara where a page&apos;s audio is. Kara then reads that audio
          and separates it in your browser, with no helper.
        </Choice>
        {rulesOn ? <Sources /> : null}
      </section>

      <Alert>
        <AlertTitle>Always there: a file</AlertTitle>
        <AlertDescription>
          On any video, you can choose an audio file of your own or drop it on Kara&apos;s panel.
          Kara remembers which file went with which page.
        </AlertDescription>
      </Alert>
    </>
  );

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-6 px-4 py-8">
      <header className="flex items-center justify-between gap-3">
        <h1 className="m-0 text-2xl font-bold tracking-tight">
          {builtIn === undefined ? 'How should Kara get the audio?' : 'Welcome to Kara'}
        </h1>
        <ThemeToggle />
      </header>
      {builtIn === undefined ? (
        sources
      ) : (
        <>
          <Ready origin={builtIn} />
          <details open={location.hash === '#sources'}>
            <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium text-muted-foreground">
              Other sites and audio sources (optional)
            </summary>
            <div className="mt-4 flex flex-col gap-6">{sources}</div>
          </details>
        </>
      )}
    </main>
  );
}

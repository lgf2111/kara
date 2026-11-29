import { createRequire } from 'node:module';

import type { ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Alert, AlertDescription, AlertTitle } from '../src/react/alert.tsx';
import { Badge } from '../src/react/badge.tsx';
import { Button } from '../src/react/button.tsx';
import { ButtonGroup, ButtonGroupText } from '../src/react/button-group.tsx';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '../src/react/card.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../src/react/collapsible.tsx';
import { Input } from '../src/react/input.tsx';
import { Kbd } from '../src/react/kbd.tsx';
import { Label } from '../src/react/label.tsx';
import { Progress } from '../src/react/progress.tsx';
import { Separator } from '../src/react/separator.tsx';
import { Skeleton } from '../src/react/skeleton.tsx';
import { Switch } from '../src/react/switch.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../src/react/tabs.tsx';
import { Textarea } from '../src/react/textarea.tsx';
import { ThemeToggle } from '../src/react/theme-toggle.tsx';

/** Markup on its own, so each assertion reads like the element it checks. */
function html(element: ReactElement): string {
  return renderToString(element);
}

/** A token or a class, never a literal colour: the palette lives in theme.css. */
function expectNoHex(markup: string): void {
  expect(markup).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
}

function expectClean(markup: string): void {
  expectNoHex(markup);
}

const COMPONENTS = [
  'alert',
  'badge',
  'button',
  'button-group',
  'card',
  'collapsible',
  'input',
  'kbd',
  'label',
  'progress',
  'separator',
  'skeleton',
  'switch',
  'tabs',
  'textarea',
  'theme-toggle',
] as const;

describe('the export map', () => {
  const require = createRequire(import.meta.url);

  for (const name of COMPONENTS) {
    it(`resolves @kara/ui/react/${name} to its source file`, () => {
      expect(require.resolve(`@kara/ui/react/${name}`)).toMatch(
        new RegExp(`src/react/${name}\\.tsx$`, 'u'),
      );
    });
  }
});

describe('Button', () => {
  it('renders a 40 px button by default', () => {
    const markup = html(<Button>Start karaoke</Button>);
    expect(markup).toContain('<button');
    expect(markup).toContain('data-slot="button"');
    expect(markup).toContain('h-10');
    expect(markup).toContain('Start karaoke');
    expectClean(markup);
  });

  it('has the sm, lg and xl heights the plan asks for', () => {
    expect(html(<Button size="sm">Stop</Button>)).toContain('h-8');
    expect(html(<Button size="lg">Continue</Button>)).toContain('h-12');
    expect(html(<Button size="xl">Download the extension</Button>)).toContain('h-[52px]');
  });

  it('wears the anchor through render, href and all', () => {
    const markup = html(
      <Button render={<a href="/extension/" />} variant="outline">
        How to install
      </Button>,
    );
    expect(markup).toContain('<a');
    expect(markup).not.toContain('<button');
    expect(markup).toContain('href="/extension/"');
    expect(markup).toContain('data-slot="button"');
    expectClean(markup);
  });

  it('keeps the disabled guard and the destructive variant', () => {
    expect(html(<Button disabled>Stop</Button>)).toContain('disabled');
    expect(html(<Button variant="destructive">Try again</Button>)).toContain(
      'text-destructive',
    );
  });
});

describe('Badge', () => {
  it('renders a status word with the badge slot', () => {
    const markup = html(<Badge>Live</Badge>);
    expect(markup).toContain('<span');
    expect(markup).toContain('data-slot="badge"');
    expect(markup).toContain('rounded-4xl');
    expect(markup).toContain('Live');
    expectClean(markup);
  });

  it('can be an anchor', () => {
    const markup = html(
      <Badge variant="outline" render={<a href="/extension/" />}>
        Install guide
      </Badge>,
    );
    expect(markup).toContain('<a');
    expect(markup).toContain('href="/extension/"');
    expect(markup).toContain('text-foreground');
    expectClean(markup);
  });
});

describe('Switch', () => {
  it('is a switch with aria-checked, on and off', () => {
    const on = html(<Switch defaultChecked aria-label="Play the original track" />);
    expect(on).toContain('role="switch"');
    expect(on).toContain('aria-checked="true"');
    expect(on).toContain('data-slot="switch"');
    expect(on).toContain('data-slot="switch-thumb"');
    expect(on).toContain('aria-label="Play the original track"');
    expectClean(on);

    const off = html(<Switch aria-label="Play the original track" />);
    expect(off).toContain('aria-checked="false"');
    expect(off).toContain('data-unchecked');
  });

  it('grows the press target to a 48 px row without growing the track', () => {
    const markup = html(<Switch aria-label="Show advanced controls" />);
    expect(markup).toContain('after:-inset-y-[15px]');
    expect(markup).toContain('h-[18.4px]');
  });
});

describe('Progress', () => {
  it('reports a determinate value', () => {
    const markup = html(<Progress value={42} aria-label="Separating the song" />);
    expect(markup).toContain('role="progressbar"');
    expect(markup).toContain('aria-valuenow="42"');
    expect(markup).toContain('data-slot="progress"');
    expect(markup).toContain('data-slot="progress-track"');
    expect(markup).toContain('data-slot="progress-indicator"');
    expectClean(markup);
  });

  it('has no false value when the end is unknown', () => {
    const markup = html(<Progress value={null} aria-label="Getting the backing ready" />);
    expect(markup).toContain('role="progressbar"');
    expect(markup).not.toContain('aria-valuenow');
    expect(markup).toContain('data-indeterminate');
    expect(markup).toContain('animate-[kara-progress_1.4s_ease-in-out_infinite]');
    expectClean(markup);
  });
});

describe('Separator', () => {
  it('is a rule a screen reader can name', () => {
    const horizontal = html(<Separator />);
    expect(horizontal).toContain('role="separator"');
    expect(horizontal).toContain('data-slot="separator"');
    expect(horizontal).toContain('data-orientation="horizontal"');
    expectClean(horizontal);

    const vertical = html(<Separator orientation="vertical" />);
    expect(vertical).toContain('aria-orientation="vertical"');
    expect(vertical).toContain('data-[orientation=vertical]:w-px');
  });
});

describe('Alert', () => {
  it('is an alert with a title and a description', () => {
    const markup = html(
      <Alert>
        <svg aria-hidden="true" />
        <AlertTitle>Karaoke stopped</AlertTitle>
        <AlertDescription>The video would not load.</AlertDescription>
      </Alert>,
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('data-slot="alert"');
    expect(markup).toContain('data-slot="alert-title"');
    expect(markup).toContain('data-slot="alert-description"');
    expect(markup).toContain('Karaoke stopped');
    expect(markup).toContain('grid-cols-[calc(var(--spacing)*4)_1fr]');
    expectClean(markup);
  });

  it('has a destructive variant for an error', () => {
    const markup = html(
      <Alert variant="destructive">
        <AlertTitle>Karaoke stopped</AlertTitle>
        <AlertDescription>Try again.</AlertDescription>
      </Alert>,
    );
    expect(markup).toContain('text-destructive');
    expect(markup).toContain('border-destructive/35');
    expectClean(markup);
  });
});

describe('Tabs', () => {
  it('has a tablist, a tab and its panel', () => {
    const markup = html(
      <Tabs defaultValue="advanced">
        <TabsList>
          <TabsTrigger value="status">Status</TabsTrigger>
          <TabsTrigger value="advanced">Advanced</TabsTrigger>
        </TabsList>
        <TabsContent value="advanced">Cache details</TabsContent>
      </Tabs>,
    );
    expect(markup).toContain('role="tablist"');
    expect(markup).toContain('role="tab"');
    expect(markup).toContain('aria-selected="true"');
    expect(markup).toContain('role="tabpanel"');
    expect(markup).toContain('data-slot="tabs"');
    expect(markup).toContain('data-slot="tabs-list"');
    expect(markup).toContain('data-slot="tabs-trigger"');
    expect(markup).toContain('data-slot="tabs-content"');
    expect(markup).toContain('Cache details');
    expectClean(markup);
  });
});

describe('Card', () => {
  it('renders its six parts', () => {
    const markup = html(
      <Card>
        <CardHeader>
          <CardTitle>Or use a song file</CardTitle>
          <CardDescription>Stays on this device.</CardDescription>
        </CardHeader>
        <CardContent>Drop a song here.</CardContent>
        <CardFooter>
          <Button variant="outline">Choose a file</Button>
        </CardFooter>
      </Card>,
    );
    expect(markup).toContain('data-slot="card"');
    expect(markup).toContain('data-slot="card-header"');
    expect(markup).toContain('data-slot="card-title"');
    expect(markup).toContain('data-slot="card-description"');
    expect(markup).toContain('data-slot="card-content"');
    expect(markup).toContain('data-slot="card-footer"');
    expect(markup).toContain('rounded-xl');
    expect(markup).toContain('Or use a song file');
    expectClean(markup);
  });
});

describe('Collapsible', () => {
  it('opens its trigger and panel together', () => {
    const markup = html(
      <Collapsible defaultOpen>
        <CollapsibleTrigger>Backing</CollapsibleTrigger>
        <CollapsibleContent>Drums, bass and other</CollapsibleContent>
      </Collapsible>,
    );
    expect(markup).toContain('data-slot="collapsible"');
    expect(markup).toContain('data-slot="collapsible-trigger"');
    expect(markup).toContain('data-slot="collapsible-content"');
    expect(markup).toContain('aria-expanded="true"');
    expect(markup).toContain('Drums, bass and other');
    expectClean(markup);
  });

  it('is closed until asked', () => {
    const markup = html(
      <Collapsible>
        <CollapsibleTrigger>Backing</CollapsibleTrigger>
        <CollapsibleContent>Drums, bass and other</CollapsibleContent>
      </Collapsible>,
    );
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).not.toContain('Drums, bass and other');
  });
});

describe('ButtonGroup', () => {
  it('attaches a stepper around a readout', () => {
    const markup = html(
      <ButtonGroup>
        <Button variant="outline" size="icon" aria-label="Lower the key by one semitone">
          -
        </Button>
        <ButtonGroupText>Key +2</ButtonGroupText>
        <Button variant="outline" size="icon" aria-label="Raise the key by one semitone">
          +
        </Button>
      </ButtonGroup>,
    );
    expect(markup).toContain('data-slot="button-group"');
    expect(markup).toContain('data-slot="button-group-text"');
    expect(markup).toContain('Key +2');
    expect(markup).toContain(':-ms-px');
    expect(markup).toContain('tabular-nums');
    expectClean(markup);
  });
});

describe('Skeleton, Kbd, Label, Input and Textarea', () => {
  it('renders a quiet placeholder', () => {
    const markup = html(<Skeleton className="h-4 w-40" />);
    expect(markup).toContain('data-slot="skeleton"');
    expect(markup).toContain('animate-pulse');
    expect(markup).toContain('motion-reduce:animate-none');
    expectClean(markup);
  });

  it('renders a key', () => {
    const markup = html(<Kbd>[</Kbd>);
    expect(markup).toContain('<kbd');
    expect(markup).toContain('data-slot="kbd"');
    expect(markup).toContain('min-w-5');
    expectClean(markup);
  });

  it('names a control without opening a field context', () => {
    const markup = html(<Label htmlFor="advanced">Show advanced controls</Label>);
    expect(markup).toContain('<label');
    expect(markup).toContain('data-slot="label"');
    expect(markup).toContain('for="advanced"');
    expectClean(markup);
  });

  it('renders a 40 px field that pairs with the default button', () => {
    const markup = html(<Input id="song-title" placeholder="Song title" />);
    expect(markup).toContain('<input');
    expect(markup).toContain('data-slot="input"');
    expect(markup).toContain('h-10');
    expect(markup).toContain('placeholder="Song title"');
    expectClean(markup);
  });

  it('renders a multi-line field with the field’s ring and invalid state', () => {
    const markup = html(<Textarea id="lyrics" placeholder="Paste the lyrics here" />);
    expect(markup).toContain('<textarea');
    expect(markup).toContain('data-slot="textarea"');
    expect(markup).toContain('focus-visible:ring-ring/55');
    expect(markup).toContain('aria-invalid:border-destructive');
    expect(markup).toContain('placeholder="Paste the lyrics here"');
    expectClean(markup);
  });
});

describe('ThemeToggle', () => {
  it('is a 40 px icon button named for what it does', () => {
    const markup = html(<ThemeToggle />);
    expect(markup).toContain('<button');
    expect(markup).toContain('type="button"');
    expect(markup).toContain('aria-label="Switch to dark mode"');
    expect(markup).toContain('size-10');
    expect(markup).toContain('aria-hidden="true"');
    expectClean(markup);
  });

  it('lets a page ask for a larger target', () => {
    const markup = html(<ThemeToggle className="size-11" />);
    expect(markup).toContain('size-11');
    expect(markup).not.toContain('size-10');
  });
});

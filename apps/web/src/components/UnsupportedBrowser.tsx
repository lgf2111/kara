import { SUPPORTED_BROWSERS, SUPPORTED_PLATFORMS } from '../browser-support.ts';
import { SiteNav, type CurrentPage } from './SiteNav.tsx';

/** What a page shows instead of itself in a browser Kara does not run in. */
export function UnsupportedBrowser({ current }: { readonly current: CurrentPage }) {
  return (
    <>
      <SiteNav current={current} />
      <main id="main" className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 py-16 sm:px-6">
        <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.03em]">
          This browser is not supported
        </h1>
        <p className="text-[15px] leading-7 text-muted-foreground">
          Kara runs in a desktop browser built on Chrome, {SUPPORTED_PLATFORMS}. Phones and tablets,
          Safari and Firefox are not supported yet. Please open this page in one of these:
        </p>
        <ul className="list-disc pl-5 text-[15px] leading-7">
          {SUPPORTED_BROWSERS.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      </main>
    </>
  );
}

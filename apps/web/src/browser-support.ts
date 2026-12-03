/**
 * Which browsers Kara runs in: desktop Chrome and its relatives. The extension
 * is a Chrome extension, and the studio needs what desktop Chromium has
 * (enough memory, WebGPU or fast WebAssembly); a phone runs out of memory and
 * Safari and Firefox lack pieces it uses.
 */
export const SUPPORTED_BROWSERS = ['Google Chrome', 'Microsoft Edge', 'Brave', 'Opera'] as const;

export const SUPPORTED_PLATFORMS = 'on a Windows, Mac, Linux or ChromeOS computer';

interface UserAgentData {
  readonly mobile: boolean;
  readonly brands: readonly { readonly brand: string }[];
}

/**
 * Desktop Chromium, read from User-Agent Client Hints. Only Chromium has
 * them, and they say "mobile" outright, so there is no user-agent string to
 * guess at: Safari, Firefox and every iPhone browser (all WebKit) have none.
 */
export function browserSupported(nav: object = navigator): boolean {
  const data = (nav as { readonly userAgentData?: UserAgentData }).userAgentData;
  return data !== undefined && !data.mobile && data.brands.some((each) => each.brand === 'Chromium');
}

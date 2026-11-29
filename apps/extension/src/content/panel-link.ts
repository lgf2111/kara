import type { PanelHandlers } from './panel.ts';

/**
 * The line between the popup, which draws the panel, and the page's content
 * script, which owns the video and the session. The page sends the view; the
 * popup sends back the handler a click called, and a chosen file in parts,
 * since a port message is JSON and a file cannot travel whole.
 */
export const PANEL_PORT = 'kara-panel';

/** Larger than this and a message gets slow; smaller means more of them. */
export const FILE_PART_BYTES = 4 * 1024 * 1024;

type CallName = Exclude<keyof PanelHandlers, 'onFile'>;

export const CALL_NAMES: readonly CallName[] = [
  'onToggle',
  'onMode',
  'onMix',
  'onKey',
  'onDownload',
  'onDuetStart',
  'onDuetMix',
  'onDuetSwap',
  'onDuetAnchor',
  'onDuetClear',
  'onPracticeStart',
  'onPracticeStop',
  'onMicFx',
  'onRecordStart',
  'onRecordStop',
  'onSettings',
  'onUseFile',
  'onPageAudio',
  'onGrant',
];
const CALLS: ReadonlySet<string> = new Set(CALL_NAMES);

export type PopupMessage =
  | { readonly type: 'call'; readonly name: CallName; readonly arg: unknown }
  | {
      readonly type: 'file-part';
      readonly index: number;
      readonly count: number;
      readonly data: string;
      readonly name: string;
      readonly mimeType: string;
    };

/** A message from the popup, or null for anything that is not one. */
export function parsePopupMessage(raw: unknown): PopupMessage | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const m = raw as Record<string, unknown>;
  if (m['type'] === 'call' && typeof m['name'] === 'string' && CALLS.has(m['name'])) {
    return { type: 'call', name: m['name'] as CallName, arg: m['arg'] };
  }
  const { index, count, data, name, mimeType } = m;
  if (
    m['type'] === 'file-part' &&
    Number.isInteger(index) &&
    Number.isInteger(count) &&
    (index as number) >= 0 &&
    (index as number) < (count as number) &&
    typeof data === 'string' &&
    typeof name === 'string' &&
    typeof mimeType === 'string'
  ) {
    return {
      type: 'file-part',
      index: index as number,
      count: count as number,
      data,
      name,
      mimeType,
    };
  }
  return null;
}

export function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result);
      resolve(text.slice(text.indexOf(',') + 1));
    };
    reader.onerror = () => {
      reject(new Error('the file could not be read'));
    };
    reader.readAsDataURL(blob);
  });
}

/** The file again, from its base64 parts in order. */
export function fileFromParts(parts: readonly string[], name: string, mimeType: string): File {
  const bytes = parts.map((part) => Uint8Array.from(atob(part), (c) => c.charCodeAt(0)));
  return new File(bytes, name, { type: mimeType });
}

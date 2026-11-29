import {
  ChevronRight,
  Download,
  Drum,
  Guitar,
  Mic,
  Monitor,
  RotateCcw,
  ShieldCheck,
  Square,
  TriangleAlert,
  Waves,
  type IconNode,
} from 'lucide';

/**
 * Lucide's own node data, not copied paths. The vanilla panel renders these as
 * SVG children so it can keep its single 24 × 24 outline vocabulary without a
 * framework. Only the icons a surface actually draws are listed, so the
 * content script does not carry the rest of the set.
 */
export const ICONS = {
  mic: Mic,
  drum: Drum,
  guitar: Guitar,
  waves: Waves,
  chevron: ChevronRight,
  reset: RotateCcw,
  warn: TriangleAlert,
  download: Download,
  square: Square,
  monitor: Monitor,
  'shield-check': ShieldCheck,
} satisfies Record<string, IconNode>;

export type IconName = keyof typeof ICONS;

import { cva } from 'class-variance-authority';

/**
 * The panel's slice of the shared recipes.
 *
 * Tailwind generates a utility for every class name it can see, and the panel's
 * content bundle has a 120 kB budget. Pointing the panel's stylesheet at the
 * whole recipe library made it carry button, badge and toggle variants that
 * only the site and the popup draw. This file names the subset the panel
 * actually uses; `test/panel-recipes.test.ts` proves the entries that still
 * exist in the shared library match it, so the two cannot drift apart.
 */
export const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,transform] outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/55 active:translate-y-px disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/80',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        outline: 'border-border bg-background hover:bg-accent hover:text-accent-foreground',
        ghost: 'hover:bg-accent hover:text-accent-foreground',
      },
      size: {
        sm: 'h-8 gap-1.5 px-3 text-[12.5px]',
        default: 'h-10 gap-2 px-4 py-2',
        lg: 'h-12 gap-2 px-6 text-[15px]',
        'row-sm': 'h-9 w-full justify-start gap-2 px-3 text-[12.5px]',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export const badgeVariants = cva(
  "group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-4xl border border-border px-2 py-0.5 text-[12.5px] font-medium whitespace-nowrap transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/55 motion-reduce:transition-none [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        muted: 'text-muted-foreground',
      },
    },
    defaultVariants: {
      variant: 'muted',
    },
  },
);

/**
 * The panel's M and S: a hit box around a smaller face.
 *
 * Pressed is a filled surface, not a coloured outline: mute takes the
 * destructive fill with the card's dark label, solo the primary fill with the
 * primary label. Both pairs are in the palette's AA table, and the shape
 * changes as well as the colour, so the state does not rely on hue alone. The
 * face and its pressed fill are drawn in `panel.ts`, beside the row.
 */
export const panelToggleVariants = cva(
  'group relative inline-flex shrink-0 items-center justify-center rounded-md border-0 bg-transparent p-0 text-[12.5px] font-semibold text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/55 disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      // A row gives each toggle a 36 px square. Under a knob the pair shares
      // the knob's column, half each, at the same 36 px height.
      layout: { row: 'size-9', column: 'h-9 w-full' },
    },
    defaultVariants: { layout: 'row' },
  },
);

/** A native range input: 36 px hit height, 6 px track, 18 px thumb. */
export const sliderClasses =
  "h-9 w-full cursor-pointer appearance-none bg-transparent outline-none [&::-webkit-slider-runnable-track]:h-1.5 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-[linear-gradient(to_right,var(--primary)_var(--kara-fill,0%),var(--muted)_var(--kara-fill,0%))] [&::-moz-range-track]:h-1.5 [&::-moz-range-track]:rounded-full [&::-moz-range-track]:bg-[linear-gradient(to_right,var(--primary)_var(--kara-fill,0%),var(--muted)_var(--kara-fill,0%))] [&::-webkit-slider-thumb]:mt-[-6px] [&::-webkit-slider-thumb]:size-[18px] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-ring [&::-webkit-slider-thumb]:bg-background [&::-moz-range-thumb]:size-[18px] [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-ring [&::-moz-range-thumb]:bg-background focus-visible:[&::-webkit-slider-thumb]:ring-3 focus-visible:[&::-webkit-slider-thumb]:ring-ring/55 disabled:pointer-events-none disabled:opacity-50";

/** A button with role="switch" and one span child as the thumb. */
export const switchClasses =
  "peer relative inline-flex h-[18.4px] w-8 shrink-0 items-center rounded-full border border-transparent transition-colors outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/55 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none motion-reduce:[&>span]:transition-none data-checked:bg-primary data-[state=checked]:bg-primary data-unchecked:bg-input data-[state=unchecked]:bg-input [&>span]:pointer-events-none [&>span]:block [&>span]:size-4 [&>span]:translate-x-0.5 [&>span]:rounded-full [&>span]:bg-background [&>span]:transition-transform data-checked:[&>span]:translate-x-[calc(100%-2px)] data-[state=checked]:[&>span]:translate-x-[calc(100%-2px)]";

/** A progress track whose first span child is the fill. */
export const progressClasses =
  'relative flex h-1 w-full items-center overflow-x-hidden rounded-full bg-muted [&>span]:h-full [&>span]:bg-primary [&>span]:transition-all';

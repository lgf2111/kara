import { cva } from 'class-variance-authority';

/*
 * Recipes that only the React surfaces use. They live apart from recipes.ts so
 * the in-page panel's Tailwind compile, which scans recipes.ts, does not carry
 * their utilities into content.js. recipes.ts re-exports them, so the public
 * import path is unchanged; the full page preset scans this file too.
 */

export const toggleVariants = cva(
  "group/toggle inline-flex items-center justify-center gap-1 rounded-lg text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,transform] outline-none hover:bg-accent hover:text-accent-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/55 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 aria-pressed:bg-muted data-[state=on]:bg-muted data-[state=on]:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-transparent',
        outline: 'border border-input bg-transparent hover:bg-muted',
      },
      size: {
        sm: 'size-8 rounded-md',
        default: 'size-9',
        lg: 'size-11',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

/**
 * The React Progress parts. Base UI owns the width of the indicator with an
 * inline style, so the indeterminate state is the one that needs a class: a
 * short bar sliding across the track instead of a width that lies.
 */
export const progressTrackClasses =
  'relative h-1.5 w-full overflow-hidden rounded-full bg-muted';
export const progressIndicatorClasses =
  'h-full bg-primary transition-[width] duration-200 ease-out data-[indeterminate]:w-1/3 data-[indeterminate]:animate-[kara-progress_1.4s_ease-in-out_infinite] motion-reduce:animate-none! motion-reduce:transition-none';

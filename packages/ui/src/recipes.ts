import { clsx, type ClassValue } from 'clsx';
import { cva } from 'class-variance-authority';
import { twMerge } from 'tailwind-merge';

/** Merge conditional classes and let later Tailwind utilities win. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,transform] outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/55 active:translate-y-px disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/80',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        outline: 'border-border bg-background hover:bg-accent hover:text-accent-foreground',
        ghost: 'hover:bg-accent hover:text-accent-foreground',
        destructive:
          'bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20',
      },
      size: {
        sm: 'h-8 gap-1.5 px-3 text-[12.5px]',
        default: 'h-10 gap-2 px-4 py-2',
        lg: 'h-12 gap-2 px-6 text-[15px]',
        xl: 'h-[52px] gap-2.5 px-8 text-base',
        icon: 'size-9',
        'icon-lg': 'size-11',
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
        default: 'bg-primary text-primary-foreground [a]:hover:bg-primary/80',
        secondary: 'bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80',
        destructive:
          'bg-destructive/10 text-destructive focus-visible:ring-destructive/20 [a]:hover:bg-destructive/20',
        outline: 'text-foreground [a]:hover:bg-muted [a]:hover:text-muted-foreground',
        muted: 'text-muted-foreground',
        ghost: 'border-transparent hover:bg-muted hover:text-muted-foreground',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

/** A button with role="switch" and one span child as the thumb. */
export const switchClasses =
  "peer relative inline-flex h-[18.4px] w-8 shrink-0 items-center rounded-full border border-transparent transition-colors outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/55 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none motion-reduce:[&>span]:transition-none data-checked:bg-primary data-[state=checked]:bg-primary data-unchecked:bg-input data-[state=unchecked]:bg-input [&>span]:pointer-events-none [&>span]:block [&>span]:size-4 [&>span]:translate-x-0.5 [&>span]:rounded-full [&>span]:bg-background [&>span]:transition-transform data-checked:[&>span]:translate-x-[calc(100%-2px)] data-[state=checked]:[&>span]:translate-x-[calc(100%-2px)]";

// React-only recipes live apart so the panel's Tailwind compile, which scans
// this file, does not grow content.js with utilities it never uses. The public
// import path stays the same.
export {
  progressIndicatorClasses,
  progressTrackClasses,
  toggleVariants,
} from './recipes-react.ts';

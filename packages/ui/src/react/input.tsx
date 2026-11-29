import type * as React from 'react';

import { cn } from '../recipes.ts';

/**
 * A single-line field. It pairs with Button's 40 px default so a row of the
 * two lines up, and it shows a bad value through `aria-invalid` alone.
 */
export function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground transition-[color,border-color,box-shadow] duration-150 outline-none placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
        'focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/55',
        'aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20',
        'motion-reduce:transition-none',
        className,
      )}
      {...props}
    />
  );
}

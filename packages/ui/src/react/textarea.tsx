import type * as React from 'react';

import { cn } from '../recipes.ts';

/**
 * A multi-line field, the Input's border, ring and invalid state on a box that
 * grows with what is typed until its own max height, then scrolls.
 */
export function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'field-sizing-content min-h-24 w-full min-w-0 rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground transition-[color,border-color,box-shadow] duration-150 outline-none placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50',
        'focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/55',
        'aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20',
        'motion-reduce:transition-none',
        className,
      )}
      {...props}
    />
  );
}

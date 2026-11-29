import type * as React from 'react';

import { cn } from '../recipes.ts';

/**
 * A plain `<label>`, not Base UI's Field.Label: a settings row should not have
 * to open a field context just to name the switch beside it.
 */
export function Label({ className, ...props }: React.ComponentProps<'label'>) {
  return (
    <label
      data-slot="label"
      className={cn(
        'flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
}

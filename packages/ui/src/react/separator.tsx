import { Separator as SeparatorPrimitive } from '@base-ui/react/separator';

import { cn } from '../recipes.ts';

export type SeparatorProps = Omit<SeparatorPrimitive.Props, 'className'> & {
  className?: string;
};

/** A hairline between groups. Base UI adds `role="separator"` and the axis. */
export function Separator({
  className,
  orientation = 'horizontal',
  ...props
}: SeparatorProps) {
  return (
    <SeparatorPrimitive
      data-slot="separator"
      orientation={orientation}
      className={cn(
        'shrink-0 bg-border data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px',
        className,
      )}
      {...props}
    />
  );
}

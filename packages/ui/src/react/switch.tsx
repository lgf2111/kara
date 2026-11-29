import { Switch as SwitchPrimitive } from '@base-ui/react/switch';

import { cn, switchClasses } from '../recipes.ts';

export type SwitchProps = Omit<SwitchPrimitive.Root.Props, 'className'> & {
  className?: string;
};

/**
 * Base UI's switch: a span with `role="switch"` and a hidden checkbox, so it
 * submits with a form and speaks to a screen reader. The track is the panel's
 * 32 × 18 shape; the hit area is grown to a 48 px row so it can be pressed
 * without aiming. The row's label does the naming, not the thumb.
 */
export function Switch({ className, ...props }: SwitchProps) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(switchClasses, 'after:-inset-y-[15px]', className)}
      {...props}
    >
      <SwitchPrimitive.Thumb data-slot="switch-thumb" />
    </SwitchPrimitive.Root>
  );
}

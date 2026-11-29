import { useRender } from '@base-ui/react/use-render';
import type { VariantProps } from 'class-variance-authority';

import { badgeVariants, cn } from '../recipes.ts';

/**
 * A small status word. An anchor can wear it through `render`, which is how the
 * "Live" badge and its link variant stay the same shape.
 */
export type BadgeProps = useRender.ComponentProps<'span'> &
  VariantProps<typeof badgeVariants>;

export function Badge({ className, variant, render, ...props }: BadgeProps) {
  return useRender({
    defaultTagName: 'span',
    render,
    props: {
      ...props,
      'data-slot': 'badge',
      className: cn(badgeVariants({ variant }), className),
    },
  });
}

import { useRender } from '@base-ui/react/use-render';
import type { VariantProps } from 'class-variance-authority';

import { buttonVariants, cn } from '../recipes.ts';

/**
 * The one button. `render` is Base UI's composition hook: pass
 * `render={<a href="/extension/" />}` when the action navigates, and the anchor
 * keeps its href while wearing the button's classes and focus ring.
 */
export type ButtonProps = useRender.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants>;

export function Button({ className, variant, size, render, ...props }: ButtonProps) {
  return useRender({
    defaultTagName: 'button',
    render,
    props: {
      ...props,
      'data-slot': 'button',
      className: cn(buttonVariants({ variant, size }), className),
    },
  });
}

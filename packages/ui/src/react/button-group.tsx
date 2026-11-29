import { useRender } from '@base-ui/react/use-render';
import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';

import { cn } from '../recipes.ts';

/**
 * Segments share one edge: each child after the first pulls back a pixel so
 * its neighbour's border is the divider, and the outer corners alone stay
 * rounded. This is the key stepper's shape and any other attached pair.
 */
const buttonGroupVariants = cva(
  'flex w-fit items-stretch [&>*]:focus-visible:relative [&>*]:focus-visible:z-10',
  {
    variants: {
      orientation: {
        horizontal:
          '[&>*:not(:first-child)]:-ms-px [&>*:not(:first-child)]:rounded-l-none [&>*:not(:last-child)]:rounded-r-none',
        vertical:
          'flex-col [&>*:not(:first-child)]:-mt-px [&>*:not(:first-child)]:rounded-t-none [&>*:not(:last-child)]:rounded-b-none',
      },
    },
    defaultVariants: {
      orientation: 'horizontal',
    },
  },
);

export type ButtonGroupProps = React.ComponentProps<'div'> &
  VariantProps<typeof buttonGroupVariants>;

export function ButtonGroup({ className, orientation, ...props }: ButtonGroupProps) {
  return (
    <div
      data-slot="button-group"
      className={cn(buttonGroupVariants({ orientation }), className)}
      {...props}
    />
  );
}

export type ButtonGroupTextProps = useRender.ComponentProps<'span'>;

/**
 * The value between the arrows of a stepper. It is not a button, so it does not
 * take focus; it is the readout that tells the person what the arrows changed.
 */
export function ButtonGroupText({ className, render, ...props }: ButtonGroupTextProps) {
  return useRender({
    defaultTagName: 'span',
    render,
    props: {
      ...props,
      'data-slot': 'button-group-text',
      className: cn(
        "inline-flex items-center justify-center gap-1.5 rounded-md border border-border bg-muted px-3 text-sm font-medium whitespace-nowrap tabular-nums text-foreground [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
        className,
      ),
    },
  });
}

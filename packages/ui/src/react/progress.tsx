import { Progress as ProgressPrimitive } from '@base-ui/react/progress';

import { cn, progressIndicatorClasses, progressTrackClasses } from '../recipes.ts';

export type ProgressProps = Omit<ProgressPrimitive.Root.Props, 'className' | 'value'> & {
  className?: string;
  /** A number for a known share; null (the default) for an unknown one. */
  value?: number | null;
};

/**
 * Base UI's progress bar. It owns `role="progressbar"`, `aria-valuenow` and the
 * indicator's width; this file only supplies the track and the fill. A null
 * value means the work has started but its end is not known yet.
 */
export function Progress({ className, value = null, ...props }: ProgressProps) {
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={value}
      className={cn('w-full', className)}
      {...props}
    >
      <ProgressPrimitive.Track data-slot="progress-track" className={progressTrackClasses}>
        <ProgressPrimitive.Indicator
          data-slot="progress-indicator"
          className={progressIndicatorClasses}
        />
      </ProgressPrimitive.Track>
    </ProgressPrimitive.Root>
  );
}

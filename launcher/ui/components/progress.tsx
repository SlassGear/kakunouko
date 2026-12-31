// From shadcn/ui (MIT), and a state for work of unknown length.
import type { ComponentProps } from 'react';
import { Progress as ProgressPrimitive } from 'radix-ui';
import { cn } from './cn';

export function Progress({ className, value, ...props }: ComponentProps<typeof ProgressPrimitive.Root>) {
  const known = typeof value === 'number';
  return <ProgressPrimitive.Root data-slot="progress" value={known ? Math.floor(value) : null} className={cn('h-1.5 w-full overflow-hidden rounded-full bg-secondary', className)} {...props}>
    <ProgressPrimitive.Indicator data-slot="progress-indicator" style={known ? { width: `${value}%` } : undefined}
      className={`h-full rounded-full bg-(--unit,var(--primary)) ${known ? 'transition-[width] duration-300' : 'w-1/4 motion-safe:animate-pulse'}`} />
  </ProgressPrimitive.Root>;
}

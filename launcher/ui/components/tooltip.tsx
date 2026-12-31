// From shadcn/ui (MIT).
import type { ReactNode } from 'react';
import { Tooltip as TooltipPrimitive } from 'radix-ui';

export const TooltipProvider = TooltipPrimitive.Provider;

/** The name of a button that only shows a picture. `className` hides it where the name is on the button. */
export function Named({ name, className = '', children }: { name: string; className?: string; children: ReactNode }) {
  return <TooltipPrimitive.Root>
    <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content data-slot="tooltip-content" side="right" sideOffset={6} aria-hidden
        className={`z-50 rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground animate-in fade-in-0 ${className}`}>{name}</TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  </TooltipPrimitive.Root>;
}

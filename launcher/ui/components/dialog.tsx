// From shadcn/ui (MIT). The close button is up to each dialog, which knows the language.
import { useState, type ComponentProps } from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { cn } from './cn';
import { focusQuietly } from './tooltip';

export const Dialog = DialogPrimitive.Root;
export const DialogClose = DialogPrimitive.Close;

/** Where the keyboard was before the first of the dialogs that follow each other. */
let before: Element | null = null;

/** `name`: the button with this `data-dialog` gets the focus when what had it is gone, as after a change of the look. */
export function DialogContent({ name, className, children, ...props }: ComponentProps<typeof DialogPrimitive.Content> & { name: string }) {
  useState(() => { if (!document.activeElement?.closest('[role=dialog]')) before = document.activeElement; });
  return <DialogPrimitive.Portal>
    <DialogPrimitive.Overlay data-slot="dialog-overlay" className="fixed inset-0 z-50 bg-black/50 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
    <DialogPrimitive.Content data-slot="dialog-content" aria-describedby={undefined}
      onCloseAutoFocus={event => {
        event.preventDefault();
        if (document.querySelector('[role=dialog]') || document.activeElement !== document.body) return; // Another dialog or the next page took over.
        const target = before?.isConnected ? before : document.querySelector(`[data-dialog="${name}"]`);
        if (target !== document.body) focusQuietly(target);
      }}
      className={cn('no-drag fixed top-1/2 left-1/2 z-50 max-h-[calc(100vh-3rem)] w-full max-w-[calc(100%-3rem)] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-2xl border border-border bg-popover text-popover-foreground shadow-2xl outline-none duration-150 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95', className)}
      {...props}>
      {children}
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>;
}

export function DialogTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="dialog-title" className={cn('text-base leading-none font-semibold', className)} {...props} />;
}

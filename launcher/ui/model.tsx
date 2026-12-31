import { useEffect, useRef } from 'react';
import emblem from '../branding/emblem.svg';
import { unitOf } from './names';

type Machine = ReturnType<typeof import('./slassgear-vi/machines.js').mountMachine>;

/**
 * The drawn 3D machine of a tool, or the emblem for a tool that is not in our list. Only a `lively`
 * one moves, and it shows its movement when it becomes so: seven at once would keep a computer without a GPU busy.
 * All rest while the user works in another window.
 */
export function Model({ app, lively, className = '' }: { app: string; lively: boolean; className?: string }) {
  const host = useRef<HTMLSpanElement>(null), machine = useRef<Machine | null>(null), now = useRef(lively);
  const id = unitOf(app)?.id;
  useEffect(() => {
    if (!id) return;
    let gone = false;
    import('./slassgear-vi/machines.js').then(({ mountMachine }) => {
      if (gone || !host.current) return;
      machine.current = mountMachine(id, host.current);
      if (now.current && document.hasFocus()) machine.current.idle(true);
    }, () => {}); // The name below it still says everything.
    return () => { gone = true; machine.current?.destroy(); machine.current = null; };
  }, [id]);
  useEffect(() => {
    now.current = lively;
    machine.current?.idle(lively);
    if (!lively) return;
    machine.current?.act();
    const rest = () => machine.current?.idle(false), go = () => machine.current?.idle(true);
    addEventListener('blur', rest);
    addEventListener('focus', go);
    return () => { removeEventListener('blur', rest); removeEventListener('focus', go); };
  }, [lively]);
  return <span ref={host} aria-hidden className={`pointer-events-none block [&>svg]:size-full ${className}`}>{!id && <img src={emblem} alt="" className="size-full" />}</span>;
}

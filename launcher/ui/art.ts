import type { UnitId } from 'slassgear-vi/sg-01';
import { unitOf } from './names';
import m00 from 'slassgear-vi/art/sg-00.webp';
import m01 from 'slassgear-vi/art/sg-01.webp';
import m02 from 'slassgear-vi/art/sg-02.webp';
import m03 from 'slassgear-vi/art/sg-03.webp';
import m04 from 'slassgear-vi/art/sg-04.webp';
import m05 from 'slassgear-vi/art/sg-05.webp';
import m06 from 'slassgear-vi/art/sg-06.webp';

export { default as scene } from 'slassgear-vi/art/hangar.webp';

const machines: Record<UnitId, string> = { '00': m00, '01': m01, '02': m02, '03': m03, '04': m04, '05': m05, '06': m06 };
export const machineOf = (app: string): string | undefined => { const unit = unitOf(app); return unit && machines[unit.id]; };
/** The one that flies is much wider than tall. */
export const isWide = (app: string) => unitOf(app)?.id === '05';

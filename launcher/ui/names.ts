import { entryOf, type Locale } from './host';
import { UNITS } from 'slassgear-vi/sg-01';

export const unitOf = (app: string) => UNITS.find(unit => unit.id === entryOf(app)?.unit);
export const nameOf = (app: string) => unitOf(app)?.name ?? app;
/** What the tool is, in a few words. */
export const roleOf = (app: string, locale: Locale) => { const unit = unitOf(app); return unit ? (locale === 'zh-CN' ? unit.zh : unit.en.role) : ''; };

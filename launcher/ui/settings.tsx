import type { ReactNode } from 'react';
import type { Problem } from '@slassgear/libkakunouko-react';
import { scene } from './art';
import { Button } from './components/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from './components/dialog';
import { RadioGroup, RadioGroupItem } from './components/radio-group';
import { ask, host, OWN_PAGE, type Info, type Locale, type Settings, type Theme } from './host';
import type { T } from './text';
import { Section, Trouble } from './parts';
import { UpdatePart } from './tools';

/** A small picture of a look, in its own colours whatever the present look is. */
const Workbench = ({ back, panel, line, ink }: { back: string; panel: string; line: string; ink: string }) => <span className="flex h-full" style={{ background: back }}>
  <span className="flex w-[30%] flex-col gap-1 p-1.5">{[1, 0.5, 0.5].map((o, i) => <span key={i} className="h-1 rounded-full" style={{ background: ink, opacity: o * 0.6 }} />)}</span>
  <span className="mt-1 flex flex-1 flex-col gap-1 rounded-tl-md p-1.5" style={{ background: panel }}>
    <span className="h-4 rounded-sm bg-[linear-gradient(90deg,#17171c_40%,#8c2a3c)]" />{[0, 1].map(i => <span key={i} className="h-1.5 rounded-xs" style={{ background: line }} />)}</span>
</span>;
const light = <Workbench back="#f4f4f5" panel="#ffffff" line="#e4e4e7" ink="#18181b" />, dark = <Workbench back="#0c0c0e" panel="#17171b" line="#303037" ink="#ededf0" />;
const pictures: Record<Theme, ReactNode> = {
  system: <span className="grid h-full grid-cols-2"><span className="overflow-hidden">{light}</span><span className="overflow-hidden">{dark}</span></span>,
  light, dark,
  slassgear: <span className="relative block h-full"><img src={scene} alt="" className="size-full object-cover" />
    <span className="absolute inset-x-1.5 bottom-1.5 flex gap-1">{['#f43f5e', '#a855f7', '#3b82f6', '#4ade80'].map(c => <span key={c} className="h-3 flex-1 rounded-xs border bg-black/60" style={{ borderColor: c }} />)}</span></span>,
};

export function SettingsDialog({ info, problem, t, onChange, onClose }: { info: Info; problem: Problem | null; t: T; onChange(change: Partial<Settings>): void; onClose(): void }) {
  const windows = info.platform === 'win32';
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent name="settings" className="max-w-[min(38rem,calc(100%-3rem))] p-6 pb-0">
      <div className="mb-5 flex items-center justify-between"><DialogTitle>{t('settings')}</DialogTitle><DialogClose asChild><Button variant="ghost">{t('close')}</Button></DialogClose></div>
      {problem && <div className="mb-5"><Trouble problem={problem} locale={info.locale} /></div>}
      <p id="look" className="mb-2 text-sm font-medium">{t('theme')}</p>
      <RadioGroup value={info.settings.theme} onValueChange={theme => onChange({ theme: theme as Theme })} aria-labelledby="look" className="grid-cols-4">
        {(Object.keys(pictures) as Theme[]).map(theme => <label key={theme} className="cursor-pointer rounded-xl border border-border p-1.5 hover:border-input has-data-[state=checked]:border-ring has-data-[state=checked]:ring-1 has-data-[state=checked]:ring-ring">
          <span aria-hidden className="block h-17 overflow-hidden rounded-lg border border-border">{pictures[theme]}</span>
          <span className="flex items-center gap-1.5 px-0.5 pt-2 pb-0.5 text-xs font-medium"><RadioGroupItem value={theme} aria-label={t(`theme.${theme}`)} />{t(`theme.${theme}`)}</span>
        </label>)}
      </RadioGroup>
      <label className="mt-6 mb-7 flex items-center justify-between gap-4 text-sm font-medium">{t('language')}
        <select value={info.locale} onChange={event => onChange({ locale: event.target.value as Locale })}
          className="h-8 min-w-40 rounded-lg border border-input bg-popover px-2 text-sm font-normal outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50">
          <option value="zh-CN">简体中文</option><option value="en">English</option>
        </select>
      </label>
      <UpdatePart app={info.own} version={info.version} page={OWN_PAGE} note={t('noUpdates')} locale={info.locale} t={t} />
      <Section title={t('uninstallOwn')}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3"><p className="min-w-60 flex-1 text-muted-foreground">{t('aboutNote')}{!windows && ` ${t('uninstallOwnFile')}`}</p>
          <Button onClick={() => ask(windows ? host.systemApps() : host.reveal(info.own))}>{t(windows ? 'systemApps' : 'reveal')}</Button></div>
      </Section>
    </DialogContent>
  </Dialog>;
}

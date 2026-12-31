// What the user chose, in one small file. Anything unreadable falls back to the defaults.
const fs = require('node:fs');
const path = require('node:path');

const THEMES = ['system', 'light', 'dark', 'slassgear'];
const LOCALES = ['zh-CN', 'en'];

class Settings {
  constructor(file) {
    this.file = file;
  }

  /** `opened`: when each tool was last opened from here. `folder`: where new tools go, '' for the usual place. */
  read() {
    let kept = {};
    try {
      kept = JSON.parse(fs.readFileSync(this.file, 'utf8')) ?? {};
    } catch { /* The first start, or a damaged file. */ }
    const opened = Object.entries(kept.opened ?? {}).filter(([, time]) => typeof time === 'string' && !Number.isNaN(Date.parse(time)));
    return { theme: THEMES.includes(kept.theme) ? kept.theme : 'system', locale: LOCALES.includes(kept.locale) ? kept.locale : '', opened: Object.fromEntries(opened),
      folder: typeof kept.folder === 'string' && path.isAbsolute(kept.folder) ? kept.folder : '' };
  }

  #write(change) {
    fs.writeFileSync(this.file, JSON.stringify({ ...this.read(), ...change }));
    return this.read();
  }

  /** Only what the page may change. */
  change({ theme, locale }) {
    return this.#write({ ...theme !== undefined && { theme }, ...locale !== undefined && { locale } });
  }

  folder(folder) { return this.#write({ folder }); }

  opened(app, time = new Date()) {
    return this.#write({ opened: { ...this.read().opened, [app]: time.toISOString() } });
  }
}

/** The colours of the system know nothing of the third look, which is dark. */
const sourceOf = theme => (theme === 'slassgear' ? 'dark' : theme);

module.exports = { Settings, sourceOf };

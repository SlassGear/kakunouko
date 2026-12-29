// Draws icon.png from emblem.svg: node branding/build_icon.mjs
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const here = import.meta.dirname, size = 512;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: size, height: size } });
await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${readFileSync(path.join(here, 'emblem.svg'), 'utf8')}`);
await page.screenshot({ path: path.join(here, 'icon.png'), omitBackground: true });
await browser.close();

import { defineConfig } from 'vite';
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';

const at = (file: string) => fileURLToPath(new URL(file, import.meta.url));

export default defineConfig({
  base: './',
  plugins: [tailwindcss()],
  resolve: {
    alias: { '@slassgear/libkakunouko-react': at('../libkakunouko/react/src/index.ts') },
    dedupe: ['react', 'react-dom'],
  },
});

import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { VitePWA } from 'vite-plugin-pwa';

// GitHub Pages serves the site from /<repo>/. Override with BASE=/ for a custom domain.
const base = process.env.BASE ?? '/sky/';

export default defineConfig(({ command, isPreview }) => ({
  base: command === 'build' || isPreview ? base : '/',
  plugins: [
    // HTTPS for the dev server: phones only expose motion sensors and the camera to secure origins.
    ...(process.env.NO_SSL ? [] : [basicSsl()]),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Sky: star map',
        short_name: 'Sky',
        description: 'Point your phone at the sky to see stars, constellations and planets. Works offline.',
        theme_color: '#05070f',
        background_color: '#05070f',
        display: 'fullscreen',
        orientation: 'any',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Precache everything the app needs so it runs with no network at all.
        globPatterns: ['**/*.{js,css,html,svg,png,webp,json,bin,webmanifest}'],
        navigateFallback: 'index.html',
      },
    }),
  ],
  build: {
    // Compile down for older iPhones: Vite's default target assumes iOS 16.4+, and newer
    // syntax (e.g. class static blocks used by three.js) is a parse error on older WebKit,
    // which stops the whole app from starting.
    target: ['es2020', 'safari14', 'ios14', 'chrome87', 'edge88', 'firefox78'],
    chunkSizeWarningLimit: 900,
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
}));

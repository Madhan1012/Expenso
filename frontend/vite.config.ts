import react from '@vitejs/plugin-react'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    // Injects the exact built static shell + JS/CSS/font chunk list and a
    // deterministic build hash into dist/sw.js so PWA/mobile/desktop boots
    // 100% offline with Tailscale disconnected.
    {
      name: 'inject-sw-precache-manifest',
      apply: 'build',
      closeBundle(error?: Error): void {
        if (error) return
        const distDir = path.resolve(import.meta.dirname, 'dist')
        const swPath = path.join(distDir, 'sw.js')
        if (!fs.existsSync(swPath)) return

        const baseFiles = [
          '/',
          '/index.html',
          '/manifest.webmanifest',
          '/favicon.svg',
          '/icons.svg',
        ].filter((u) => u === '/' || fs.existsSync(path.join(distDir, u.slice(1))))

        const assetsDir = path.join(distDir, 'assets')
        const assetFiles: string[] = []
        if (fs.existsSync(assetsDir)) {
          for (const name of fs.readdirSync(assetsDir).sort()) {
            if (/\.(js|css|woff2)$/i.test(name)) {
              assetFiles.push(`/assets/${name}`)
            }
          }
        }

        const precacheUrls = [...baseFiles, ...assetFiles]
        let swSource = fs.readFileSync(swPath, 'utf-8')
        const hasher = crypto.createHash('sha256')
        hasher.update(swSource)
        for (const u of precacheUrls) {
          hasher.update(u)
          if (u !== '/') {
            const stat = fs.statSync(path.join(distDir, u.slice(1)))
            hasher.update(String(stat.size))
          }
        }
        const buildHash = hasher.digest('hex').slice(0, 10)

        swSource = swSource
          .replace(/__BUILD_HASH__/g, buildHash)
          .replace(/__PRECACHE_URLS__/g, JSON.stringify(precacheUrls))
        fs.writeFileSync(swPath, swSource, 'utf-8')
      },
    },
  ],
  server: {
    port: 6005,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:6004',
        changeOrigin: true,
      },
    },
  },
})

import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import fs from 'fs'

// MURAL_BOARD=http://192.168.0.156 npx vite: the dev server sends every request that is not a file
// of the page to that board. So the page of this checkout works with a real Mural, and the board
// keeps its own page and does not restart. Without MURAL_BOARD, the page runs its demo.
const board = process.env.MURAL_BOARD

function attachWorkerMiddleware(middlewares: { use: (route: string, fn: (req: unknown, res: { setHeader: (k: string, v: string) => void; end: (b: Buffer) => void }, next: () => void) => void) => void }) {
  const workerStaticFiles: Record<string, { file: string; contentType: string }> = {
    '/worker/worker.js': { file: 'main.js', contentType: 'application/javascript' },
    '/worker/oneline.js': { file: 'oneline.js', contentType: 'application/javascript' },
    '/worker/oneline.wasm': { file: 'oneline.wasm', contentType: 'application/wasm' },
  }
  for (const [route, { file, contentType }] of Object.entries(workerStaticFiles)) {
    middlewares.use(route, (_req, res, next) => {
      const filePath = path.resolve(__dirname, '../worker/dist_packed', file)
      if (fs.existsSync(filePath)) {
        res.setHeader('Content-Type', contentType)
        res.end(fs.readFileSync(filePath))
      } else {
        next()
      }
    })
  }
}

export default defineConfig({
  server: board
    ? { proxy: { '^/(?!$|index\\.html|src/|@|node_modules/|worker/)': { target: board, changeOrigin: true } } }
    : undefined,
  plugins: [
    react(),
    {
      name: 'serve-worker',
      configureServer(server) {
        attachWorkerMiddleware(server.middlewares)
      },
      configurePreviewServer(server) {
        attachWorkerMiddleware(server.middlewares)
      },
    },
  ],
  build: {
    outDir: '../data/www',
    emptyOutDir: false,
    rollupOptions: {
      output: {
        // LittleFS on the board allows 32 characters per file name, including the .gz that
        // build.py adds. mklittlefs skips a longer name and still reports success.
        assetFileNames: (asset) =>
          /\.(woff2?|ttf)$/.test(asset.names?.[0] ?? '') ? 'assets/font-[hash][extname]' : 'assets/[name]-[hash][extname]',
      },
    },
  },
  base: './',
})

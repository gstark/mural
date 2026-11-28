import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  resolve: {
    alias: {
      // Resolve paper from ui/node_modules so worker/src tests run headless in Node
      // without triggering worker/node_modules/jsdom + native node-canvas.
      paper: path.resolve(__dirname, 'node_modules/paper'),
    },
  },
  test: {
    include: ['src/**/*.test.ts', '../worker/src/**/*.test.ts'],
    environment: 'node',
  },
})

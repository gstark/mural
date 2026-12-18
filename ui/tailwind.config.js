/** @type {import('tailwindcss').Config} */
const token = (name) => `rgb(var(--${name}) / <alpha-value>)`

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      // Painted wall and marker ink. Values live in src/index.css, per color scheme.
      colors: {
        wall: token('wall'),
        paper: token('paper'),
        plaster: token('plaster'),
        well: token('well'),
        line: token('line'),
        nail: token('nail'),
        ink: token('ink'),
        muted: token('muted'),
        marker: { DEFAULT: token('marker'), strong: token('marker-strong'), ink: token('marker-ink') },
        caution: token('caution'),
        ok: token('ok'),
        warn: token('warn'),
      },
      fontFamily: {
        sans: ['"Schibsted Grotesk"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        panel: '14px',
        control: '10px',
      },
      // The block of a progress bar with no known amount: it has 1/4 of the width of the bar.
      keyframes: {
        'bar-slide': { from: { transform: 'translateX(-100%)' }, to: { transform: 'translateX(400%)' } },
      },
      animation: {
        'bar-slide': 'bar-slide 1.4s ease-in-out infinite',
      },
    },
  },
  plugins: [],
}

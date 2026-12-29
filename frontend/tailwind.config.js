/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: {
          950: '#07080c',
          900: '#0c0e14',
          850: '#11141d',
          800: '#161a26',
          700: '#1f2536',
        },
        accent: {
          cyan: '#06b6d4',
          teal: '#14b8a6',
          indigo: '#6366f1',
        },
      },
      fontFamily: {
        sans: ['Inter', 'Segoe UI', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['JetBrains Mono', 'Cascadia Code', 'Consolas', 'monospace'],
      },
      boxShadow: {
        glass: '0 12px 36px -8px rgba(0, 0, 0, 0.65), inset 0 1px 0 0 rgba(255, 255, 255, 0.06)',
        glow: '0 0 24px -4px rgba(6, 182, 212, 0.35)',
      },
    },
  },
  plugins: [],
};

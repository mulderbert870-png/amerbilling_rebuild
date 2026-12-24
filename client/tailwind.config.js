import plugin from 'tailwindcss/plugin'

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        fadeUp: {
          '0%': { opacity: '0', transform: 'translateY(24px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        fadeInUp: {
          '0%': { opacity: '0', transform: 'translateY(20px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
      animation: {
        'fade-in': 'fadeIn 0.5s ease-out both',
        'fade-up': 'fadeUp 0.6s ease-out both',
        'fade-in-up': 'fadeInUp 0.6s ease-out both',
      },
      animationDelay: {
        '0': '0ms',
        '75': '75ms',
        '150': '150ms',
        '200': '200ms',
        '300': '300ms',
        '500': '500ms',
        '700': '700ms',
        '1000': '1000ms',
        '1300': '1300ms',
        '1600': '1600ms',
        '1900': '1900ms',
        '2200': '2200ms',
      },
      boxShadow: {
        card: '0 1px 2px rgba(15,27,45,.06)',
        raised: '0 1px 3px rgba(15,27,45,.08), 0 4px 12px rgba(15,27,45,.05)',
        pop: '0 20px 50px rgba(7,26,51,.25)',
      },
      colors: {
        // Matrix brand colors, taken from the logo. Used by the redesigned pages; `primary` below
        // stays for the pages not yet redesigned.
        navy: {
          50: '#EEF4FB',
          100: '#D6E4F5',
          200: '#ADC9EB',
          300: '#7EA9DD',
          400: '#4A84C9',
          500: '#1F62B0',
          600: '#0B4F9E', // the logo's navy
          700: '#0A4185',
          800: '#0B356B',
          900: '#0B2A52',
          950: '#071A33',
        },
        steel: {
          50: '#EDF7FA',
          100: '#D2EAF2',
          500: '#3E86A6', // the teal of "Matrix" in the logo
          600: '#2F6F8C',
          700: '#255A72',
        },
        crimson: {
          50: '#FDEDEE',
          100: '#FAD4D6',
          600: '#C8232B', // the logo's red: only for delete and errors
          700: '#A81C23',
        },
        canvas: '#F4F6FA',
        ink: '#0F1B2D',
        line: { DEFAULT: '#E3E8EF', strong: '#CBD5E1' },
        primary: {
          50: '#eff6ff',
          100: '#dbeafe',
          200: '#bfdbfe',
          300: '#93c5fd',
          400: '#60a5fa',
          500: '#3b82f6',
          600: '#2563eb',
          700: '#1d4ed8',
          800: '#1e40af',
          900: '#1e3a8a',
        },
      },
    },
  },
  plugins: [
    plugin(function ({ matchUtilities, theme }) {
      matchUtilities(
        {
          'animate-delay': (value) => ({
            animationDelay: value,
          }),
        },
        { values: theme('animationDelay', {}) }
      )
    }),
  ],
}

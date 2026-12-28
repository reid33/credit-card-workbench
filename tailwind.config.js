/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#172033',
        mist: '#f5f7fb',
        brand: '#3655d8',
        mint: '#0f9f82',
        coral: '#e66b5d',
      },
      boxShadow: {
        card: '0 12px 32px rgba(23, 32, 51, .06)',
      },
    },
  },
  plugins: [],
};

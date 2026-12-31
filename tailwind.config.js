// Keep existing utilities (including opacity modifiers) on the same palette as the CSS tokens.
const pine = {
  50: '#EDF5F2', 100: '#DCEDE7', 200: '#BFDCD2',
  600: '#136A55', 700: '#0F5C4D', 800: '#0B483C', 900: '#103A33', 950: '#0D302A',
};
const rose = {
  50: '#FDF2F3', 100: '#FAE4E7', 200: '#F4C8CE', 300: '#ECA3AD',
  500: '#CC4455', 600: '#B43444', 700: '#B43444', 800: '#912D3B', 900: '#782A35', 950: '#501C23',
};
const amber = {
  50: '#FEF7EC', 100: '#FCEBCF', 200: '#F7D9A6', 300: '#EABF7C',
  500: '#D48224', 600: '#A46013', 700: '#945811', 800: '#804C12', 900: '#693E10', 950: '#492A0C',
};
const emerald = {
  50: '#ECF7F3', 100: '#D7EFE6', 200: '#B4E2D4',
  500: '#1C8A6F', 600: '#167860', 700: '#136A55', 800: '#105845', 900: '#104538',
};

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#141B19',
        mist: '#F6F7F4',
        navy: pine[900],
        brand: pine[700],
        'brand-hover': pine[800],
        'brand-soft': pine[50],
        mint: emerald[500],
        coral: rose[500],
        slate: {
          50: '#F8FAF9', 100: '#F2F4F3', 200: '#E6EAE6', 300: '#C7D2CE',
          400: '#7C8B87', 500: '#62706C', 600: '#53625E', 700: '#384642', 800: '#24312D', 900: '#141B19',
        },
        blue: pine,
        indigo: pine,
        rose,
        red: rose,
        amber,
        orange: amber,
        emerald,
        teal: emerald,
      },
      fontWeight: {
        extrabold: '700',
        black: '700',
      },
      boxShadow: {
        card: '0 1px 2px rgba(15, 24, 22, 0.03), 0 8px 24px -8px rgba(15, 24, 22, 0.06)',
      },
    },
  },
  plugins: [],
};

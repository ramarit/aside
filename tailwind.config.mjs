import tailwindcssAnimate from 'tailwindcss-animate';
import twColors from 'tw-colors';
import { createThemes } from 'tw-colors';

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    './src/**/*.{astro,html,js,jsx,md,mdx,svelte,ts,tsx,vue}',
    './node_modules/preline/preline.js',
    './node_modules/preline/dist/*.js'
  ],
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      colors: {
        // Keep your existing CSS variable-based colors for components
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
      },
    },
  },
  plugins: [
    tailwindcssAnimate,
    createThemes({
      // Theme palettes for the landing page builder
      modern: {
        'brand': {
          '50': '#EFF6FF',
          '100': '#DBEAFE',
          '200': '#BFDBFE',
          '300': '#93C5FD',
          '400': '#60A5FA',
          '500': '#3B82F6',
          '600': '#2563EB',
          '700': '#1D4ED8',
          '800': '#1E40AF',
          '900': '#1E3A8A',
          '950': '#172554'
        },
        'surface': {
          '50': '#F9FAFB',
          '100': '#F3F4F6',
          '200': '#E5E7EB',
          '300': '#D1D5DB',
          '400': '#9CA3AF',
          '500': '#6B7280',
          '600': '#4B5563',
          '700': '#374151',
          '800': '#1F2937',
          '900': '#111827',
          '950': '#030712'
        }
      },
      emerald: {
        'brand': {
          '50': '#ECFDF5',
          '100': '#D1FAE5',
          '200': '#A7F3D0',
          '300': '#6EE7B7',
          '400': '#34D399',
          '500': '#10B981',
          '600': '#059669',
          '700': '#047857',
          '800': '#065F46',
          '900': '#064E3B',
          '950': '#022C22'
        },
        'surface': {
          '50': '#F0FDF4',
          '100': '#DCFCE7',
          '200': '#BBF7D0',
          '300': '#86EFAC',
          '400': '#4ADE80',
          '500': '#22C55E',
          '600': '#16A34A',
          '700': '#15803D',
          '800': '#166534',
          '900': '#14532D',
          '950': '#052E16'
        }
      },
      purple: {
        'brand': {
          '50': '#FAF5FF',
          '100': '#F3E8FF',
          '200': '#E9D5FF',
          '300': '#D8B4FE',
          '400': '#C084FC',
          '500': '#A855F7',
          '600': '#9333EA',
          '700': '#7E22CE',
          '800': '#6B21A8',
          '900': '#581C87',
          '950': '#3B0764'
        },
        'surface': {
          '50': '#FAFAFF',
          '100': '#F5F3FF',
          '200': '#EDE9FE',
          '300': '#DDD6FE',
          '400': '#C4B5FD',
          '500': '#A78BFA',
          '600': '#8B5CF6',
          '700': '#7C3AED',
          '800': '#6D28D9',
          '900': '#5B21B6',
          '950': '#2E1065'
        }
      },
      sunset: {
        'brand': {
          '50': '#FFF7ED',
          '100': '#FFEDD5',
          '200': '#FED7AA',
          '300': '#FDBA74',
          '400': '#FB923C',
          '500': '#F97316',
          '600': '#EA580C',
          '700': '#C2410C',
          '800': '#9A3412',
          '900': '#7C2D12',
          '950': '#431407'
        },
        'surface': {
          '50': '#FFFBEB',
          '100': '#FEF3C7',
          '200': '#FDE68A',
          '300': '#FCD34D',
          '400': '#FBBF24',
          '500': '#F59E0B',
          '600': '#D97706',
          '700': '#B45309',
          '800': '#92400E',
          '900': '#78350F',
          '950': '#451A03'
        }
      },
      midnight: {
        'brand': {
          '50': '#EEF2FF',
          '100': '#E0E7FF',
          '200': '#C7D2FE',
          '300': '#A5B4FC',
          '400': '#818CF8',
          '500': '#6366F1',
          '600': '#4F46E5',
          '700': '#4338CA',
          '800': '#3730A3',
          '900': '#312E81',
          '950': '#1E1B4B'
        },
        'surface': {
          '50': '#18181B',
          '100': '#27272A',
          '200': '#3F3F46',
          '300': '#52525B',
          '400': '#71717A',
          '500': '#A1A1AA',
          '600': '#D4D4D8',
          '700': '#E4E4E7',
          '800': '#F4F4F5',
          '900': '#FAFAFA',
          '950': '#FFFFFF'
        }
      },
      rose: {
        'brand': {
          '50': '#FFF1F2',
          '100': '#FFE4E6',
          '200': '#FECDD3',
          '300': '#FDA4AF',
          '400': '#FB7185',
          '500': '#F43F5E',
          '600': '#E11D48',
          '700': '#BE123C',
          '800': '#9F1239',
          '900': '#881337',
          '950': '#4C0519'
        },
        'surface': {
          '50': '#FFF0F6',
          '100': '#FFE4EE',
          '200': '#FFD1E3',
          '300': '#FFADD2',
          '400': '#FF7EB8',
          '500': '#FF5FA3',
          '600': '#FF3D8B',
          '700': '#E91E7C',
          '800': '#C11766',
          '900': '#A01358',
          '950': '#5F0A3A'
        }
      }
    }, {
      // Use 'class' strategy to apply themes
      defaultTheme: 'modern',
      strict: false
    })
  ],
}
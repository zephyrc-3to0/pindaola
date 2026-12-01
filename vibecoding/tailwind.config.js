/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        // Natural Organic 设计令牌
        cream: '#FAF6F1',
        linen: '#E9E0D4',
        paper: '#FFFDF9',
        bark: '#5C4033',
        barkDark: '#46311F',
        sage: '#8B9D77',
        sageSoft: '#E7EDE0',
        sageDeep: '#4F6244',
        terracotta: '#D4A373',
        terracottaSoft: '#F6E7D8',
        teal: '#75A191',
        tealSoft: '#E2EEEA',
        // 语义主色（保留旧类名，映射到有机色）
        primary: '#5C4033',
        primaryDark: '#46311F',
        ink: '#3A2C22',
        muted: '#6B5B4D',
        canvas: '#FAF6F1',
        hero: '#F3EAE0',
        detail: '#F5EFE6',
        success: '#4F6244',
        successSoft: '#E7EDE0',
        danger: '#A8432F',
        dangerSoft: '#F8E3DC',
        warning: '#8A5A1F',
        warningSoft: '#F6E9D2',
        // 用暖灰替换默认冷灰，保证未改造页面也保持大地色基调
        slate: {
          50: '#FAF7F2',
          100: '#F3EDE5',
          200: '#E9E0D4',
          300: '#D8CCBB',
          400: '#B5A491',
          500: '#8E7C69',
          600: '#7A6A5C',
          700: '#5C4B3D',
          800: '#46382D',
          900: '#2F251E',
        },
        // 兼容层：把旧紫色阶映射为亚麻/陶土色，避免历史页面残留紫色
        purple: {
          50: '#F6F1E9',
          100: '#EFE6D8',
          200: '#E4D6C2',
          300: '#D6C2A6',
          400: '#C8AE8C',
          500: '#B99A73',
          600: '#A8855E',
          700: '#8C6B48',
          800: '#6F5338',
          900: '#523D29',
        },
      },
      borderRadius: {
        card: '24px',
        panel: '20px',
        control: '16px',
      },
      boxShadow: {
        card: '0 1px 2px rgba(92, 64, 51, 0.05), 0 10px 30px -22px rgba(92, 64, 51, 0.35)',
        hover: '0 2px 4px rgba(92, 64, 51, 0.06), 0 16px 36px -24px rgba(92, 64, 51, 0.4)',
        float: '0 4px 14px rgba(92, 64, 51, 0.08), 0 24px 56px -30px rgba(92, 64, 51, 0.45)',
        button: '0 1px 2px rgba(70, 49, 31, 0.18), 0 8px 18px -12px rgba(70, 49, 31, 0.45)',
      },
      fontFamily: {
        sans: ['Inter', '"PingFang SC"', '"Hiragino Sans GB"', '"Microsoft YaHei"', '"Noto Sans SC"', 'sans-serif'],
        serif: ['Fraunces', 'Georgia', '"Songti SC"', '"SimSun"', '"Noto Serif SC"', 'serif'],
      },
    },
  },
  plugins: [],
}

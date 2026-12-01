import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => ({
  // Cloudflare Pages 使用根路径；GitHub Actions 通过专用构建模式使用仓库子路径。
  base: mode === 'github-pages' ? '/ai-carpool-assistant/' : '/',
  plugins: [react()],
  server: {
    // 阶段 3：本地开发把审核 API 代理到 pindao_collector_v2 的 FastAPI
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
    },
  },
}))

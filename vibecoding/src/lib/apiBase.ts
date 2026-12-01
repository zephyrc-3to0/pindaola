/**
 * 后端 API 地址前缀（部署基线 · 上线配置）。
 *
 * - 本地开发：VITE_API_BASE 不设，值为空字符串，所有请求走 Vite 代理 /api → 127.0.0.1:8000，
 *   与原有行为完全一致。
 * - 线上构建：GitHub Actions 通过仓库变量 VITE_API_BASE 注入后端地址
 *   （如 https://api.example.com），前端全部请求与图片 URL 都会带上此前缀。
 *
 * 所有 /api 调用与图片地址拼接统一从这里取值，禁止在组件里写第二份拼接逻辑。
 */
export const API_BASE: string =
  ((import.meta as any).env?.VITE_API_BASE as string | undefined) ?? ''

/**
 * 拼接完整后端 URL。path 必须以 '/' 开头（如 '/api/public/events'）。
 * VITE_API_BASE 已在构建期去除尾部斜杠，避免出现双斜杠。
 */
export function apiUrl(path: string): string {
  const base = API_BASE.replace(/\/+$/, '')
  return `${base}${path}`
}

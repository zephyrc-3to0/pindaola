/**
 * 后端 API 地址前缀（部署基线 · 上线配置）。
 *
 * - 本地开发：VITE_API_BASE 不设或为空串，默认指向 Cloudflare 快速隧道地址
 *   （https://consist-release-obtained-assistance.trycloudflare.com），
 *   混合内容拦截解除后前端直接打隧道，不再依赖 vite proxy /api → 127.0.0.1:8000。
 * - 线上构建：GitHub Actions 通过仓库变量 VITE_API_BASE 注入后端地址
 *   （如 https://api.example.com），优先于默认值。空串等同于未设，回退默认值。
 * - 隧道为快速隧道：服务器重启后地址会变，变了改下面 DEFAULT 常量并重新部署。
 *
 * 所有 /api 调用与图片地址拼接统一从这里取值，禁止在组件里写第二份拼接逻辑。
 */
const DEFAULT_API_BASE = 'https://consist-release-obtained-assistance.trycloudflare.com'

// 收口包：VITE_API_BASE 为空串也回退默认（变量未设时构建产物为隧道地址，避免空串走同源）
const injectedBase = (import.meta as any).env?.VITE_API_BASE as string | undefined
export const API_BASE: string =
  injectedBase && injectedBase.length > 0 ? injectedBase : DEFAULT_API_BASE

/**
 * 拼接完整后端 URL。path 必须以 '/' 开头（如 '/api/public/events'）。
 * VITE_API_BASE 已在构建期去除尾部斜杠，避免出现双斜杠。
 */
export function apiUrl(path: string): string {
  const base = API_BASE.replace(/\/+$/, '')
  return `${base}${path}`
}

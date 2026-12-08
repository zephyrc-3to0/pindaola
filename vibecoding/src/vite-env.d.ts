/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 部署子路径前缀（Pages 子路径 /pindaola/ 时为 '/pindaola/'）；加载快照/经验库等 public 资源用此前缀拼接，避免绝对路径在子路径下 404。 */
  readonly BASE_URL: string
  readonly MODE: string
  readonly DEV: boolean
  readonly PROD: boolean
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** Base URL of the Cloudflare Worker, e.g. https://meta-showandtell-auth.<you>.workers.dev */
  readonly VITE_API_BASE?: string;
}

/// <reference types="vite/client" />

// Typed env vars used by the Terminal. Augments Vite's ImportMetaEnv so
// `import.meta.env.VITE_*` is properly typed (and gives autocomplete).
// All values are strings or undefined - Vite never injects other types.
interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?:        string
  readonly VITE_MERCHANT_WALLET_ID?:  string
  readonly VITE_RPC_URL?:             string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

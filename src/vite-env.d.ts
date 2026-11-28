/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" in the hosted (Vercel) build, which adds the home page at "/". Unset for local `npm run dev`. */
  readonly VITE_HOSTED?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

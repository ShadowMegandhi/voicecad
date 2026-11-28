// The hosted build (scripts/build-vercel.mjs) bundles .py files as plain text.
declare module '*.py' {
  const source: string;
  export default source;
}

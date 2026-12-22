/// <reference types="vite/client" />
declare module "*.js";
declare module "*?url&no-inline" { const url: string; export default url; }

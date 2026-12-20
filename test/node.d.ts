// Minimal Node typings for the packaging test; the package itself needs no @types/node.
declare module "node:fs" {
  export function existsSync(p: string): boolean;
  export function readFileSync(p: string, enc: "utf8"): string;
}
declare module "node:path" {
  export function resolve(...p: string[]): string;
}
declare module "node:url" {
  export function fileURLToPath(u: string | URL): string;
}

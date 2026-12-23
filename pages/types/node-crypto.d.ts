// Minimal ambient declarations for the node:crypto functions used by the Pages
// Functions. @cloudflare/workers-types does not declare node: modules and
// @types/node would clash with the Workers globals, so only what the code
// imports is declared here. Referenced from functions/_shared/digest-runtime.ts
// so the Reactor tsconfig program sees it too.
declare module "node:crypto" {
  export function randomBytes(size: number): {
    toString(encoding: "base64" | "hex"): string;
  };
  export function createHash(algorithm: string): {
    update(data: string): {
      digest(): Uint8Array;
      digest(encoding: "hex"): string;
    };
  };
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
}

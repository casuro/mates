import { flue } from "@flue/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [flue()],
  build: {
    rollupOptions: {
      // Optional native peers of `ws` (pulled in through convex's node
      // client). Both call sites are guarded by try/catch and Node's builtin
      // `buffer.isUtf8` makes them dead code anyway, but the Linux rolldown
      // binding resolves them eagerly and fails the build when they are
      // absent — where macOS defers to a runtime require. Externalizing keeps
      // the behavior identical on both.
      external: ["utf-8-validate", "bufferutil"],
    },
  },
  server: {
    // Node binds "localhost" to ::1 only on macOS, and every tunnel (Tailscale
    // Funnel, cloudflared) proxies to 127.0.0.1, so they would get a refused
    // connection at the last hop. Bind the IPv4 loopback explicitly.
    host: "127.0.0.1",
    // Dev tunnels for the Convex shadow trigger (cloudflared / localtunnel /
    // Tailscale Funnel). The free services proved unreliable in practice -
    // trycloudflare 404s at the edge and localtunnel 502s after a few
    // requests - so .ts.net is the one worth reaching for first.
    allowedHosts: [".trycloudflare.com", ".loca.lt", ".ts.net"],
  },
});

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

function readRelease() {
  const releaseTag = process.env.NOVA_RELEASE_TAG?.trim();
  if (releaseTag) {
    if (!/^v\d[\w.-]*$/.test(releaseTag)) throw new Error("NOVA_RELEASE_TAG deve essere un tag di versione, ad esempio v1.3.");
    return { version: releaseTag.slice(1), exact: true };
  }
  try {
    const description = execFileSync("git", ["describe", "--tags", "--match", "v[0-9]*", "--long", "--dirty"], {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const release = /^v(.+)-(\d+)-g[\da-f]+(-dirty)?$/.exec(description);
    if (release) return { version: release[1], exact: release[2] === "0" && !release[3] };
  } catch {
    // Builds from a source archive can provide the tag through NOVA_RELEASE_TAG.
  }
  return { version: null, exact: false };
}

export default defineConfig({
  plugins: [react()],
  define: { __NOVA_RELEASE__: JSON.stringify(readRelease()) },
  resolve: {
    alias: {
      "@nova/shared": fileURLToPath(new URL("../../packages/shared/src/index.ts", import.meta.url)),
    },
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:3001",
    },
  },
});

# ATAX Theme Pack Architecture

ATAX supports bundled themes (`aurelkeep`, `hexcraft`) and remotely discovered theme packs stored in the private Supabase Storage bucket `atax-theme-packs`.

## Canonical Storage Layout

No mapping manifest or JSON file is required. Object paths determine theme ID, appearance mode, asset category, semantic role, and format:

```text
theme-packs/<theme-id>/<light|dark>/
  nodes/<role>.body.<png|webp|jpg|jpeg|gif|svg>
  icons/<role>.sprite.<png|webp|jpg|jpeg|gif|svg>
  ui/<element>[.body].<png|webp|jpg|jpeg|gif|svg>
  fonts/<display|body|mono>.<woff2|woff|ttf|otf>
```

Examples:
- `theme-packs/aurelkeep/dark/nodes/vision.body.png`
- `theme-packs/hexcraft/light/icons/vision.sprite.webp`
- `theme-packs/obsidian-forge/dark/ui/tile.body.png`
- `theme-packs/obsidian-forge/dark/ui/button.body.png`
- `theme-packs/obsidian-forge/dark/ui/panel.body.png`
- `theme-packs/obsidian-forge/dark/ui/section.body.png`
- `theme-packs/obsidian-forge/dark/fonts/display.woff2`

## Runtime Delivery & Security

1. `GET /api/settings/themes` discovers valid packs from `atax-theme-packs` via server-side Supabase Storage APIs (`ensureThemePackBucket` creates the private bucket if missing).
2. `GET /api/theme-assets/*` proxies private Storage objects with `x-content-type-options: nosniff`, traversal rejection, MIME allowlisting, and an 8 MiB per-asset size limit without exposing Supabase credentials to the browser. Both Node (`server.ts`) and Cloudflare Worker (`worker-dashboard.ts`) serve these routes.
3. `ATAXThemeProvider` (`src/theme/ATAXTheme.tsx`) merges bundled themes with discovered remote packs, applies deterministic tokens and bundled SVG surface frames, loads matched Google Fonts or remote `@font-face` font packs, and binds CSS variables (`--atax-theme-*` and `--atax-theme-asset-*`).

## Standardized Typography & UI Surfaces

UI text uses standardized semantic classes in `src/index.css`:
- `.atax-text-h1`, `.atax-text-h2`, `.atax-text-h3`
- `.atax-text-node-title`
- `.atax-text-body`, `.atax-text-label`, `.atax-text-mono`, `.atax-text-small`

UI containers participate in theme-pack body artwork via:
- `data-theme-surface="tile" | "button" | "panel" | "section"`
- `[data-node-shape]` for graph nodes (falling back to `node-body:default` and semantic SVG bodies)
- `header` (`ui:topbar`) and `[role="toolbar"]` (`ui:toolbar`)

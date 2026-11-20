# Website brand assets

Drop-in favicons, app icons, and logos for the Saphron Sua site. When you move the
web project into `website/`, copy this `brand/` folder to the site's public root (so
the files resolve at `/brand/...`) or adjust the paths below.

## Favicon / head tags
Add to the `<head>` of the landing page and the app shell:

```html
<link rel="icon" href="/brand/favicon.svg" type="image/svg+xml" />
<link rel="icon" href="/brand/favicon-32.png" sizes="32x32" type="image/png" />
<link rel="icon" href="/brand/favicon-16.png" sizes="16x16" type="image/png" />
<link rel="apple-touch-icon" href="/brand/apple-touch-icon.png" />
<link rel="manifest" href="/brand/site.webmanifest" />
<meta name="theme-color" content="#FF514F" />
```

## In-page logo
- Header / nav: use `saphron-sua-wordmark.svg` (mark + “Saphron Sua”).
- Compact spots, loaders, the app’s top bar: use `saphron-sua-mark.svg` (mark only).
- On the gold→coral hero or any dark section, use the white mark
  (`../..​/brand/saphron-sua-mark-white.svg`).

```html
<img src="/brand/saphron-sua-wordmark.svg" alt="Saphron Sua" height="40" />
```

Replace any existing placeholder logo/graduation-cap references in the landing and
app markup with these. The favicon files were generated from `favicon-tile.svg`
(rounded gradient tile with the white saffron bloom).

## Files
`favicon.svg`, `favicon-16.png`, `favicon-32.png`, `favicon-48.png`,
`apple-touch-icon.png` (180), `icon-192.png`, `icon-512.png` (maskable),
`site.webmanifest`, `saphron-sua-mark.svg`, `saphron-sua-wordmark.svg`.

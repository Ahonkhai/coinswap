import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * Content Security Policy for the built site: the browser runs only this site's
 * own scripts and talks only to our API and CoinGecko (prices). If a script were
 * ever injected (for example to swap a deposit address), the browser blocks it.
 */
function contentSecurityPolicy(): Plugin {
  return {
    name: 'content-security-policy',
    apply: 'build',
    transformIndexHtml(html) {
      const api = process.env.VITE_API_URL ? new URL(process.env.VITE_API_URL).origin : ''
      const policy = [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self' data:",
        `connect-src 'self' https://api.coingecko.com${api ? ` ${api}` : ''}`,
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join('; ')
      return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`)
    },
  }
}

// VITE_BASE lets the same build work at "/" (local, custom domain)
// or under a sub-path such as "/coinswap/" on GitHub Pages.
export default defineConfig({
  base: process.env.VITE_BASE || '/',
  plugins: [react(), contentSecurityPolicy()],
})

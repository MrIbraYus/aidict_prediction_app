import type { MetadataRoute } from 'next'

/** Web app manifest: lets phones install Aidict to the Home Screen as a standalone app (required for iPhone push). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'Aidict',
    short_name: 'Aidict',
    description: 'Football predictions with honest, calibrated probabilities.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#0f0d0d',
    theme_color: '#0f0d0d',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
}

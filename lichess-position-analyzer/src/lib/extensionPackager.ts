import JSZip from 'jszip';
import type { ExtensionFileEntry } from '../types/chess';

export const EXTENSION_SOURCE_FILES: ExtensionFileEntry[] = [
  {
    path: 'manifest.json',
    label: 'manifest.json',
    role: 'Manifest V3 permissions, host matchers, WASM CSP, and service worker wiring',
    language: 'json',
  },
  {
    path: 'engine-policy.js',
    label: 'engine-policy.js',
    role: 'Shared code-controlled per-mode boolean flags (all default false) and computeEngineAllowed gate',
    language: 'javascript',
  },
  {
    path: 'content.js',
    label: 'content.js',
    role: 'Chessground DOM parser, SAN replay FEN builder, SPA observer, Shadow DOM sidebar, and gate reporting',
    language: 'javascript',
  },
  {
    path: 'background.js',
    label: 'background.js',
    role: 'Service worker enforcing engineAllowed before Stockfish dispatch, tab state sync, and action badge',
    language: 'javascript',
  },
  {
    path: 'engine.js',
    label: 'engine.js',
    role: 'Stockfish WASM Web Worker UCI controller with MultiPV and stale-job cancellation',
    language: 'javascript',
  },
  {
    path: 'offscreen.html',
    label: 'offscreen.html',
    role: 'MV3 offscreen document hosting the single shared Stockfish WASM Web Worker',
    language: 'html',
  },
  {
    path: 'offscreen.js',
    label: 'offscreen.js',
    role: 'Offscreen worker host relaying UCI updates to background.js and Shadow DOM panel',
    language: 'javascript',
  },
  {
    path: 'popup.html',
    label: 'popup.html',
    role: 'Compact 420px extension popup markup with mini-board, eval bar, and sidebar toggle',
    language: 'html',
  },
  {
    path: 'popup.js',
    label: 'popup.js',
    role: 'Popup UI controller subscribing to the shared offscreen Stockfish engine',
    language: 'javascript',
  },
  {
    path: 'styles.css',
    label: 'styles.css',
    role: 'Extension popup styling with tabular metrics and dark tactical board palette',
    language: 'css',
  },
  {
    path: 'content.css',
    label: 'content.css',
    role: 'Non-interfering Lichess page stylesheet',
    language: 'css',
  },
];

const BINARY_AND_VENDOR_ASSETS = [
  'vendor/chess.global.js',
  'vendor/chess.esm.js',
  'engine/stockfish-19-lite-single.js',
  'engine/stockfish-19-lite-single.wasm',
  'icons/icon16.png',
  'icons/icon48.png',
  'icons/icon128.png',
];

export async function fetchExtensionSourceText(relativePath: string): Promise<string> {
  const res = await fetch(`/extension/${relativePath}`);
  if (!res.ok) throw new Error(`Failed to load /extension/${relativePath}`);
  return res.text();
}

export async function downloadExtensionZip(): Promise<void> {
  const zip = new JSZip();
  const root = zip.folder('lichess-position-analyzer');
  if (!root) throw new Error('Unable to initialize ZIP archive');

  const allPaths = [
    ...EXTENSION_SOURCE_FILES.map((f) => f.path),
    ...BINARY_AND_VENDOR_ASSETS,
  ];

  await Promise.all(
    allPaths.map(async (relPath) => {
      const res = await fetch(`/extension/${relPath}`);
      if (!res.ok) throw new Error(`Missing extension asset: ${relPath}`);
      const buf = await res.arrayBuffer();
      root.file(relPath, buf);
    })
  );

  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'lichess-position-analyzer-mv3.zip';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

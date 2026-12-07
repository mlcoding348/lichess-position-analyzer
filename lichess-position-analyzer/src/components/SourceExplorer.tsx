import React, { useEffect, useState } from 'react';
import { Copy, Check, FileCode2 } from 'lucide-react';
import { EXTENSION_SOURCE_FILES, fetchExtensionSourceText } from '../lib/extensionPackager';

export const SourceExplorer: React.FC = () => {
  const [selectedPath, setSelectedPath] = useState<string>(EXTENSION_SOURCE_FILES[0].path);
  const [fileContents, setFileContents] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);

  const activeFile = EXTENSION_SOURCE_FILES.find((f) => f.path === selectedPath) || EXTENSION_SOURCE_FILES[0];

  useEffect(() => {
    let cancelled = false;
    if (fileContents[selectedPath]) return;

    setLoading(true);
    setError('');
    fetchExtensionSourceText(selectedPath)
      .then((text) => {
        if (!cancelled) {
          setFileContents((prev) => ({ ...prev, [selectedPath]: text }));
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load source file');
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedPath, fileContents]);

  const currentCode = fileContents[selectedPath] || '';

  const handleCopy = async () => {
    if (!currentCode) return;
    await navigator.clipboard.writeText(currentCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Architecture Pipeline */}
      <section className="bg-[#11192C] border border-[#24324A] rounded-xl p-5 flex flex-col gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-100">Manifest V3 Extension Architecture</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Four-stage isolated pipeline keeping DOM observation, extension routing, and WASM engine execution non-blocking.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          {[
            {
              step: '01. Lichess DOM & Shadow Panel',
              file: 'content.js · engine-policy.js · vendor/chess.global.js',
              desc: 'Reads <cg-board> CSS transforms, replays SAN moves, resolves the 11 Lichess modeKeys, and mounts the draggable Shadow DOM sidebar.',
            },
            {
              step: '02. MV3 Service Worker & Gate',
              file: 'background.js · engine-policy.js',
              desc: 'Computes the authoritative engineAllowed boolean per tab and stops/withholds Stockfish whenever a mode boolean is false or paused.',
            },
            {
              step: '03. Single Offscreen WASM Host',
              file: 'offscreen.js · engine.js · stockfish-19-lite-single.wasm',
              desc: 'Hosts one shared Stockfish WASM Web Worker with MultiPV=3 and stop/go cancellation across SPA navigation.',
            },
            {
              step: '04. Persistent Sidebar & Popup',
              file: 'Shadow DOM · popup.html · popup.js',
              desc: 'Shows live FEN & board metadata even when locked, clearly explaining code-gated modes vs. user pause vs. terminal positions.',
            },
          ].map((item) => (
            <div
              key={item.step}
              className="bg-[#0B1120] border border-[#24324A] rounded-lg p-3.5 flex flex-col gap-1.5"
            >
              <div className="text-xs font-semibold text-slate-100">{item.step}</div>
              <div className="text-[11px] font-mono text-emerald-400">{item.file}</div>
              <p className="text-xs text-slate-400 leading-relaxed">{item.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* File Viewer */}
      <section className="bg-[#11192C] border border-[#24324A] rounded-xl overflow-hidden grid grid-cols-1 lg:grid-cols-[260px_1fr]">
        <aside className="border-b lg:border-b-0 lg:border-r border-[#24324A] p-3 flex flex-col gap-1 bg-[#0E1526]">
          <div className="px-2 py-1.5 text-xs font-semibold text-slate-400">Extension Files</div>
          {EXTENSION_SOURCE_FILES.map((file) => {
            const active = file.path === selectedPath;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={`w-full text-left px-3 py-2 rounded-md text-xs flex items-center gap-2 transition-colors cursor-pointer ${
                  active
                    ? 'bg-emerald-500/15 text-emerald-300 font-semibold'
                    : 'text-slate-300 hover:bg-[#18233B]'
                }`}
              >
                <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                <span className="font-mono truncate">{file.label}</span>
              </button>
            );
          })}

          <div className="mt-3 pt-3 border-t border-[#24324A] px-2 flex flex-col gap-1 text-[11px] text-slate-400">
            <span className="font-medium text-slate-300">Bundled Local Assets</span>
            <span className="font-mono">engine/stockfish-19-lite-single.js</span>
            <span className="font-mono">engine/stockfish-19-lite-single.wasm</span>
            <span className="font-mono">vendor/chess.global.js</span>
            <span className="font-mono">vendor/chess.esm.js</span>
            <span className="font-mono">icons/icon16|48|128.png</span>
          </div>
        </aside>

        <div className="flex flex-col min-w-0">
          <div className="px-4 py-3 border-b border-[#24324A] flex flex-wrap items-center justify-between gap-2 bg-[#131D33]">
            <div className="min-w-0">
              <div className="text-xs font-mono font-semibold text-slate-100">{activeFile.label}</div>
              <div className="text-xs text-slate-400">{activeFile.role}</div>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              disabled={!currentCode}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1B263B] hover:bg-[#24324A] disabled:opacity-50 text-slate-200 border border-[#2C3B57] rounded-md transition-colors cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy File'}</span>
            </button>
          </div>

          <div className="bg-[#090E1A] p-4 overflow-auto max-h-[560px]">
            {loading ? (
              <p className="text-xs text-slate-400">Loading {activeFile.label}...</p>
            ) : error ? (
              <p className="text-xs text-rose-400">{error}</p>
            ) : (
              <pre className="text-xs font-mono text-slate-200 leading-relaxed whitespace-pre overflow-x-auto">
                <code>{currentCode}</code>
              </pre>
            )}
          </div>
        </div>
      </section>
    </div>
  );
};

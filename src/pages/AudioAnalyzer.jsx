import React, { useRef, useState } from "react";
import MusicTempo from "music-tempo";
import WaveSurfer from "wavesurfer.js";

/* ============== Utils de áudio / BPM ============== */

function toMono(audioBuffer) {
  if (audioBuffer.numberOfChannels === 1) return audioBuffer.getChannelData(0);
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = audioBuffer.getChannelData(1);
  const out = new Float32Array(audioBuffer.length);
  for (let i = 0; i < out.length; i++) out[i] = 0.5 * (ch0[i] + ch1[i]);
  return out;
}

function downsample(signal, sampleRate, targetRate = 2000) {
  const step = Math.max(1, Math.floor(sampleRate / targetRate));
  const outLen = Math.floor(signal.length / step);
  const out = new Float32Array(outLen);
  for (let i = 0, j = 0; i < outLen; i++, j += step) out[i] = signal[j];
  return { data: out, rate: Math.round(sampleRate / step) };
}

function onsetEnvelope(ds, rate) {
  const diff = new Float32Array(ds.length);
  for (let i = 1; i < ds.length; i++) diff[i] = Math.abs(ds[i] - ds[i - 1]);

  const win = Math.max(1, Math.floor(0.01 * rate)); // ~10ms
  const env = new Float32Array(diff.length);
  let acc = 0;
  for (let i = 0; i < diff.length; i++) {
    acc += diff[i];
    if (i >= win) acc -= diff[i - win];
    env[i] = acc / Math.min(i + 1, win);
  }
  return env;
}

function detectPeaks(env, rate) {
  // limiar dinâmico
  let mean = 0, sq = 0;
  for (let i = 0; i < env.length; i++) { mean += env[i]; sq += env[i]*env[i]; }
  mean /= env.length;
  const std = Math.sqrt(Math.max(1e-12, sq / env.length - mean * mean));
  const threshold = mean + 1.0 * std;

  const refractory = Math.floor(0.12 * rate); // 120 ms
  const peaks = [];
  let last = -refractory;

  for (let i = 1; i < env.length - 1; i++) {
    if (env[i] > threshold && env[i] > env[i - 1] && env[i] >= env[i + 1]) {
      if (i - last >= refractory) { peaks.push(i); last = i; }
    }
  }
  return peaks.map((idx) => idx / rate);
}

function bpmByAutocorr(env, rate) {
  const minLag = Math.floor(0.25 * rate); // 240 BPM
  const maxLag = Math.floor(1.0 * rate); // 60 BPM
  let bestLag = -1, bestVal = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < env.length; i++) sum += env[i] * env[i + lag];
    if (sum > bestVal) { bestVal = sum; bestLag = lag; }
  }
  if (bestLag <= 0) return null;
  const periodSec = bestLag / rate;
  return 60 / periodSec;
}

function normalizeBpm(bpm, min = 70, max = 180) {
  if (!bpm || !isFinite(bpm)) return null;
  while (bpm < min) bpm *= 2;
  while (bpm > max) bpm /= 2;
  return Math.round(bpm * 10) / 10;
}

function estimateBpm(audioBuffer) {
  const mono = toMono(audioBuffer);
  const { data: ds, rate } = downsample(mono, audioBuffer.sampleRate, 2000);
  const env = onsetEnvelope(ds, rate);

  const peaks = detectPeaks(env, rate);
  const intervals = [];
  for (let i = 0; i < peaks.length - 1; i++) {
    const d = peaks[i + 1] - peaks[i];
    if (d >= 0.25 && d <= 1.0) intervals.push(d);
  }
  if (intervals.length >= 3) {
    const sorted = intervals.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const med = sorted.length % 2 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
    const norm = normalizeBpm(60 / med);
    if (norm) return norm;
  }
  const ac = normalizeBpm(bpmByAutocorr(env, rate));
  if (ac) return ac;

  if (peaks.length >= 3) {
    const rawMs = [];
    for (let i = 0; i < peaks.length - 1; i++) rawMs.push((peaks[i + 1] - peaks[i]) * 1000);
    try {
      const mt = new MusicTempo(rawMs);
      const norm = normalizeBpm(mt.tempo);
      if (norm) return norm;
    } catch {}
  }
  return null;
}

/* ============== Utils de arquivo / export / imagem ============== */

function sanitizeName(name) {
  return name
    .replace(/\.[^/.]+$/, "")              // remove extensão
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")// inválidos
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function dataURLtoBlob(dataUrl) {
  const [head, data] = dataUrl.split(",");
  const mime = head.match(/data:(.*?);base64/)[1];
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function extOf(filename) {
  const m = filename.match(/\.[^/.]+$/);
  return m ? m[0] : "";
}

// Gera thumbnail 1280x720 com a capa e título
async function generateThumbnail(coverDataUrl, title) {
  const W = 1280, H = 720;
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");

  // fundo gradiente dark neon
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, "#0b0f19");
  g.addColorStop(1, "#1b2136");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // glow radial sutil
  const rg = ctx.createRadialGradient(W*0.7, H*0.3, 100, W*0.7, H*0.3, 700);
  rg.addColorStop(0, "rgba(99,102,241,0.35)");  // indigo
  rg.addColorStop(1, "transparent");
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, W, H);

  // capa (quadrada) com sombra
  if (coverDataUrl) {
    const img = await new Promise((res, rej) => {
      const im = new Image();
      im.crossOrigin = "anonymous";
      im.onload = () => res(im);
      im.onerror = rej;
      im.src = coverDataUrl;
    });
    const size = Math.min(W*0.42, H*0.8);
    const x = W*0.08, y = (H - size) / 2;

    // sombra
    ctx.shadowColor = "rgba(0,0,0,0.6)";
    ctx.shadowBlur = 30;
    ctx.drawImage(img, x, y, size, size);
    ctx.shadowBlur = 0;
  }

  // textos
  const titleText = (title || "Sem Título").toUpperCase();
  ctx.fillStyle = "#e5e7eb"; // gray-200
  ctx.font = "bold 70px Inter, ui-sans-serif, system-ui, Arial";
  ctx.textBaseline = "top";

  // quebra de linha simples pro título
  const maxWidth = W * 0.44;
  const words = titleText.split(" ");
  const lines = [];
  let line = "";
  for (const w of words) {
    const testLine = line ? line + " " + w : w;
    if (ctx.measureText(testLine).width < maxWidth) {
      line = testLine;
    } else {
      if (line) lines.push(line);
      line = w;
    }
    if (lines.length >= 2) break; // no máx. 2 linhas grandes
  }
  if (line && lines.length < 3) lines.push(line);

  const tx = W * 0.54;
  let ty = H * 0.28;

  // “SISTEMA LAJE” selo
  ctx.fillStyle = "#93c5fd"; // azul claro
  ctx.font = "600 26px Inter, ui-sans-serif, system-ui, Arial";
  ctx.fillText("SISTEMA LAJE", tx, ty);
  ty += 50;

  // título com glow sutil
  ctx.fillStyle = "#e5e7eb";
  ctx.shadowColor = "rgba(34,211,238,0.35)"; // cyan glow
  ctx.shadowBlur = 18;
  ctx.font = "800 72px Inter, ui-sans-serif, system-ui, Arial";
  for (const ln of lines) {
    ctx.fillText(ln, tx, ty);
    ty += 85;
  }
  ctx.shadowBlur = 0;

  // rodapé
  ctx.fillStyle = "#a5b4fc"; // indigo-200
  ctx.font = "600 24px Inter, ui-sans-serif";
  ctx.fillText("YouTube Thumbnail • 1280×720", tx, H - 80);

  // exporta PNG
  const dataUrl = canvas.toDataURL("image/png");
  return dataURLtoBlob(dataUrl);
}

/* ============== Componente principal ============== */

export default function AudioAnalyzer() {
  const [items, setItems] = useState([]); // {id, file, name, meta, bpm, duration, sampleRate, channels, coverDataUrl}
  const [loading, setLoading] = useState(false);
  const [baseDir, setBaseDir] = useState(null); // DirectoryHandle
  const waveContainers = useRef({}); // id -> div
  const wavePlayers = useRef({}); // id -> WaveSurfer

  // jsmediatags via CDN (UMD)
  const loadJSMediaTags = async () => {
    if (!window.jsmediatags) {
      await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://cdn.jsdelivr.net/npm/jsmediatags@3.9.7/dist/jsmediatags.min.js";
        s.onload = resolve;
        s.onerror = reject;
        document.body.appendChild(s);
      });
    }
    return window.jsmediatags;
  };

  const analyzeOne = async (file) => {
    const id = `${file.name}-${file.size}-${file.lastModified}`;
    const name = sanitizeName(file.name);
    const jsmediatags = await loadJSMediaTags();

    // 1) Metadados + capa (não bloqueante)
    let tags = {};
    let coverDataUrl = null;
    await new Promise((res) => {
      jsmediatags.read(file, {
        onSuccess: (tag) => {
          tags = tag.tags || {};
          if (tags.picture) {
            const { data, format } = tags.picture;
            let b64 = "";
            for (let i = 0; i < data.length; i++) b64 += String.fromCharCode(data[i]);
            coverDataUrl = `data:${format};base64,${window.btoa(b64)}`;
          }
          res();
        },
        onError: () => res(),
      });
    });

    // 2) Decode + BPM + props técnicas
    const arrayBuffer = await file.arrayBuffer();
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);

    const duration = Number(audioBuffer.duration.toFixed(2));
    const sampleRate = audioBuffer.sampleRate;
    const channels = audioBuffer.numberOfChannels;
    const bpm = estimateBpm(audioBuffer);

    // 3) WaveSurfer
    setTimeout(() => {
      const container = waveContainers.current[id];
      if (!container) return;
      try {
        if (wavePlayers.current[id]) wavePlayers.current[id].destroy();
        const ws = WaveSurfer.create({
          container,
          waveColor: "#6366f1",
          progressColor: "#22d3ee",
          cursorColor: "#a855f7",
          height: 120,
          barWidth: 2,
          responsive: true,
        });
        ws.load(URL.createObjectURL(file));
        wavePlayers.current[id] = ws;
      } catch (e) {
        console.error("WaveSurfer error:", e);
      }
    }, 150);

    return {
      id,
      file,
      name,
      meta: {
        artist: tags.artist || null,
        album: tags.album || null,
        title: tags.title || null,
        year: tags.year || null,
        genre: tags.genre || null,
      },
      coverDataUrl,
      bpm,
      duration,
      sampleRate,
      channels,
    };
  };

  const handleFiles = async (ev) => {
    const files = Array.from(ev.target.files || []);
    if (!files.length) return;
    setLoading(true);
    try {
      const results = [];
      for (const f of files) {
        // processa em série (mais estável em máquina modesta)
        // eslint-disable-next-line no-await-in-loop
        results.push(await analyzeOne(f));
      }
      setItems((curr) => [...curr, ...results]);
    } catch (e) {
      console.error(e);
      alert("Falha ao analisar alguns arquivos.");
    } finally {
      setLoading(false);
      ev.target.value = ""; // limpa input pra permitir reimportar
    }
  };

  const togglePlay = (id) => {
    const ws = wavePlayers.current[id];
    if (!ws) return;
    ws.isPlaying() ? ws.pause() : ws.play();
  };

  /* ============== Exportação (File System Access API) ============== */

  const pickBaseFolder = async () => {
    if (!window.showDirectoryPicker) {
      alert("Seu navegador não permite salvar pastas (File System Access API). Use Chrome/Brave/Edge.");
      return;
    }
    try {
      const dir = await window.showDirectoryPicker({ mode: "readwrite" });
      setBaseDir(dir);
    } catch {}
  };

  const saveFile = async (dirHandle, filename, blobOrFile) => {
    const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(blobOrFile);
    await writable.close();
  };

  const exportOne = async (item) => {
    // pede pasta base se não tiver
    if (!baseDir) {
      await pickBaseFolder();
      if (!baseDir) return;
    }
    const folderName = sanitizeName(item.meta?.title || item.name);
    const subdir = await baseDir.getDirectoryHandle(folderName, { create: true });

    // 1) arquivo original
    await saveFile(subdir, `${folderName}${extOf(item.file.name)}`, item.file);

    // 2) capa (se houver)
    if (item.coverDataUrl) {
      const coverBlob = dataURLtoBlob(item.coverDataUrl);
      await saveFile(subdir, `${folderName}-cover.${coverBlob.type.split("/")[1]}`, coverBlob);
    }

    // 3) thumbnail YouTube
    const thumbBlob = await generateThumbnail(item.coverDataUrl, item.meta?.title || item.name);
    await saveFile(subdir, `${folderName}-thumbnail-1280x720.png`, thumbBlob);

    // 4) relatório JSON
    const json = {
      file: item.file.name,
      name: folderName,
      bpm: item.bpm,
      duration: item.duration,
      sampleRate: item.sampleRate,
      channels: item.channels,
      meta: item.meta,
      exportedAt: new Date().toISOString(),
    };
    await saveFile(
      subdir,
      `${folderName}-relatorio.json`,
      new Blob([JSON.stringify(json, null, 2)], { type: "application/json" })
    );

    // 5) relatório TXT
    const txt =
      `Arquivo: ${item.file.name}\n` +
      `Nome: ${folderName}\n` +
      `BPM: ${item.bpm ?? "Não identificado"}\n` +
      `Duração: ${item.duration}s\n` +
      `Sample Rate: ${item.sampleRate} Hz\n` +
      `Canais: ${item.channels}\n` +
      `Artista: ${item.meta?.artist ?? "—"}\n` +
      `Álbum: ${item.meta?.album ?? "—"}\n` +
      `Título: ${item.meta?.title ?? "—"}\n` +
      `Ano: ${item.meta?.year ?? "—"}\n` +
      `Gênero: ${item.meta?.genre ?? "—"}\n` +
      `Exportado em: ${new Date().toLocaleString()}\n`;
    await saveFile(subdir, `${folderName}-relatorio.txt`, new Blob([txt], { type: "text/plain" }));
  };

  const exportAll = async () => {
    if (!items.length) return alert("Nada para exportar ainda.");
    if (!baseDir) {
      await pickBaseFolder();
      if (!baseDir) return;
    }
    for (const it of items) {
      // eslint-disable-next-line no-await-in-loop
      await exportOne(it);
    }
    alert("Exportação concluída.");
  };

  /* ============== Render ============== */

  return (
    <div className="min-h-screen bg-gradient-to-b from-gray-900 to-gray-800 text-white p-6">
      <div className="max-w-6xl mx-auto">
        <h1 className="text-3xl font-bold text-indigo-400 mb-4">
          🎧 Analisador de Áudio – Sistema Laje
        </h1>

        <div className="flex flex-wrap items-center gap-3 mb-6">
          <label className="bg-indigo-600 hover:bg-indigo-500 cursor-pointer px-5 py-3 rounded-lg text-sm font-medium">
            Importar áudio(s)
            <input
              type="file"
              accept="audio/*"
              multiple
              className="hidden"
              onChange={handleFiles}
            />
          </label>

          <button
            onClick={pickBaseFolder}
            className="bg-sky-600 hover:bg-sky-500 px-5 py-3 rounded-lg text-sm font-medium"
          >
            Selecionar pasta base
          </button>

          <button
            onClick={exportAll}
            className="bg-emerald-600 hover:bg-emerald-500 px-5 py-3 rounded-lg text-sm font-medium"
          >
            Exportar tudo
          </button>

          {baseDir && (
            <span className="text-xs text-gray-300">
              Pasta base selecionada ✅
            </span>
          )}
        </div>

        {loading && <p className="text-yellow-400">Processando arquivos…</p>}

        <div className="space-y-8">
          {items.map((it) => (
            <div
              key={it.id}
              className="bg-gray-800/60 rounded-xl shadow p-5 border border-gray-700"
            >
              <div
                ref={(el) => {
                  waveContainers.current[it.id] = el;
                }}
                className="mb-3"
              />
              <div className="flex items-center gap-3 mb-4">
                <button
                  onClick={() => togglePlay(it.id)}
                  className="bg-indigo-600 hover:bg-indigo-500 px-4 py-2 rounded-md text-sm font-medium"
                >
                  ▶️ / ⏸️
                </button>
                <p className="text-sm text-gray-300">
                  Arquivo: <span className="text-gray-100">{it.file.name}</span>
                </p>
              </div>

              <div className="flex gap-6">
                {it.coverDataUrl && (
                  <img
                    src={it.coverDataUrl}
                    alt="Capa"
                    className="w-36 h-36 rounded-lg object-cover shadow-md"
                  />
                )}

                <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-sm">
                  <p><span className="text-gray-400">🎵 BPM:</span> {it.bpm ?? "Não identificado"}</p>
                  <p><span className="text-gray-400">🕒 Duração:</span> {it.duration}s</p>
                  <p><span className="text-gray-400">🎚️ Sample Rate:</span> {it.sampleRate} Hz</p>
                  <p><span className="text-gray-400">🔊 Canais:</span> {it.channels}</p>
                  <p><span className="text-gray-400">🎤 Artista:</span> {it.meta?.artist ?? "—"}</p>
                  <p><span className="text-gray-400">💿 Álbum:</span> {it.meta?.album ?? "—"}</p>
                  <p><span className="text-gray-400">🎶 Título:</span> {it.meta?.title ?? "—"}</p>
                  <p><span className="text-gray-400">📅 Ano:</span> {it.meta?.year ?? "—"}</p>
                  <p><span className="text-gray-400">🎧 Gênero:</span> {it.meta?.genre ?? "—"}</p>
                </div>
              </div>

              <div className="mt-4 flex gap-3">
                <button
                  onClick={() => exportOne(it)}
                  className="bg-emerald-600 hover:bg-emerald-500 px-4 py-2 rounded-md text-sm font-medium"
                >
                  Exportar esta música
                </button>
              </div>
            </div>
          ))}
        </div>

        {!items.length && (
          <p className="text-gray-400 mt-8">
            Importe um ou mais arquivos de áudio para começar a análise.
          </p>
        )}
      </div>
    </div>
  );
}

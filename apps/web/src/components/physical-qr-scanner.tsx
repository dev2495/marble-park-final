'use client';

import { useEffect, useRef, useState } from 'react';
import type { IScannerControls } from '@zxing/browser';
import { Camera, CameraOff, CheckCircle2, Flashlight, FlashlightOff, RefreshCcw, ScanLine } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type PhysicalQrScannerProps = {
  onDetected: (payload: string) => void | Promise<void>;
  busy?: boolean;
  compact?: boolean;
  placeholder?: string;
  /** The camera stays open for one label after another. The same label counts again once it has left the frame. */
  continuous?: boolean;
  /** While the person answers a question about the last scan, the camera stays on but reads nothing. */
  paused?: boolean;
  /** What the last scan did, shown over the picture: "Added: …". */
  feedback?: string;
};

/** A label in front of the lens is read many times a second. It counts again after this long out of view. */
const SAME_LABEL_MS = 1500;

/** A short beep and buzz, so the person can keep looking at the shelf. */
function scanned(audio: AudioContext | null) {
  try { navigator.vibrate?.(60); } catch { /* not on this phone */ }
  if (!audio) return;
  try {
    const tone = audio.createOscillator(); const volume = audio.createGain();
    tone.frequency.value = 1320; volume.gain.value = 0.08;
    tone.connect(volume).connect(audio.destination); tone.start(); tone.stop(audio.currentTime + 0.09);
  } catch { /* sound is only a help */ }
}

function cameraMessage(error: unknown) {
  const name = String((error as any)?.name || '');
  if (name === 'NotAllowedError') return 'Camera access was blocked. Allow Camera for this site in Safari settings, then try again.';
  if (name === 'NotFoundError') return 'No camera is available on this device.';
  if (name === 'NotReadableError') return 'The camera is already in use by another app or browser tab.';
  return 'Camera could not start. You can still use a handheld scanner or paste the printed code.';
}

export function PhysicalQrScanner({ onDetected, busy = false, compact = false, placeholder = 'Scan QR or enter its printed code…', continuous = false, paused = false, feedback }: PhysicalQrScannerProps) {
  const [manual, setManual] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [lastPayload, setLastPayload] = useState('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const lockedRef = useRef(false);
  const [torch, setTorch] = useState<'none' | 'off' | 'on'>('none');
  const seenRef = useRef({ payload: '', at: 0 });
  const audioRef = useRef<AudioContext | null>(null);
  // The camera's callback outlives a render, so it reads the latest of these.
  const latest = useRef({ onDetected, blocked: busy || paused });
  latest.current = { onDetected, blocked: busy || paused };

  const stopCamera = () => {
    controlsRef.current?.stop();
    controlsRef.current = null;
    if (videoRef.current?.srcObject) {
      for (const track of (videoRef.current.srcObject as MediaStream).getTracks()) track.stop();
      videoRef.current.srcObject = null;
    }
    void audioRef.current?.close().catch(() => undefined);
    audioRef.current = null;
    setCameraOpen(false);
    setTorch('none');
    lockedRef.current = false;
  };

  async function toggleTorch() {
    const track = (videoRef.current?.srcObject as MediaStream | null)?.getVideoTracks()[0];
    if (!track) return;
    const next = torch !== 'on';
    try { await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] }); setTorch(next ? 'on' : 'off'); } catch { setTorch('none'); }
  }

  useEffect(() => () => stopCamera(), []);

  async function startCamera() {
    if (cameraOpen) return stopCamera();
    setCameraError('');
    setCameraOpen(true);
    lockedRef.current = false;
    seenRef.current = { payload: '', at: 0 };
    try { audioRef.current = new AudioContext(); } catch { audioRef.current = null; }
    try {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (!videoRef.current) throw new Error('Camera surface is unavailable');
      // Loaded with the first scan: the reader is large, and most visits to these screens never open the camera.
      const { BrowserQRCodeReader } = await import('@zxing/browser');
      if (!videoRef.current) return;
      const reader = new BrowserQRCodeReader(undefined, { delayBetweenScanAttempts: 150, delayBetweenScanSuccess: continuous ? 250 : 900 });
      controlsRef.current = await reader.decodeFromConstraints(
        { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } },
        videoRef.current,
        async (result) => {
          const payload = result?.getText()?.trim();
          if (!payload) return;
          const now = Date.now();
          const still = continuous && payload === seenRef.current.payload && now - seenRef.current.at < SAME_LABEL_MS;
          if (still) { seenRef.current.at = now; return; }
          if (lockedRef.current || latest.current.blocked) return;
          lockedRef.current = true;
          seenRef.current = { payload, at: now };
          setLastPayload(payload);
          scanned(audioRef.current);
          if (!continuous) { window.setTimeout(stopCamera, 120); await latest.current.onDetected(payload); return; }
          try { await latest.current.onDetected(payload); } finally { lockedRef.current = false; }
        },
      );
      const track = (videoRef.current?.srcObject as MediaStream | null)?.getVideoTracks()[0];
      setTorch((track?.getCapabilities?.() as { torch?: boolean } | undefined)?.torch ? 'off' : 'none');
    } catch (error) {
      stopCamera();
      setCameraError(cameraMessage(error));
    }
  }

  async function submitManual() {
    const payload = manual.trim();
    if (!payload || busy) return;
    setLastPayload(payload);
    setManual('');
    await onDetected(payload);
  }

  return <div className={compact ? 'stack-2' : 'stack-3'}>
    <div className="flex flex-col gap-2 sm:flex-row">
      <div className="relative min-w-0 flex-1">
        <ScanLine className="absolute left-3 top-3 h-4 w-4 text-[var(--ink-4)]"/>
        <Input
          autoCapitalize="characters"
          autoCorrect="off"
          inputMode="text"
          value={manual}
          onChange={(event) => setManual(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); submitManual(); } }}
          placeholder={placeholder}
          className="pl-9"
          aria-label="Scanned QR payload or printed label code"
        />
      </div>
      <Button type="button" variant="outline" disabled={busy} onClick={startCamera} className="shrink-0">
        {cameraOpen ? <CameraOff className="mr-2 h-4 w-4"/> : <Camera className="mr-2 h-4 w-4"/>}
        {cameraOpen ? 'Close camera' : 'Scan with camera'}
      </Button>
      <Button type="button" disabled={busy || !manual.trim()} onClick={submitManual} className="shrink-0">
        <ScanLine className="mr-2 h-4 w-4"/>{busy ? 'Checking…' : 'Look up'}
      </Button>
    </div>
    {cameraOpen ? <div className="relative overflow-hidden rounded-2xl border border-emerald-300 bg-black shadow-inner">
      <video ref={videoRef} muted playsInline className={`w-full object-cover ${compact ? 'max-h-72' : 'max-h-[28rem]'}`} aria-label="Live QR scanner camera"/>
      <div className="pointer-events-none absolute inset-0 grid place-items-center">
        <div className="h-44 w-44 rounded-3xl border-2 border-white/90 shadow-[0_0_0_999px_rgba(0,0,0,.36)] sm:h-56 sm:w-56"/>
      </div>
      <p className="absolute bottom-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/70 px-3 py-1.5 text-xs font-semibold text-white">{paused ? 'Answer below, then scan the next label' : busy ? 'Checking…' : continuous && lastPayload ? 'Ready for the next label' : 'Hold the MP QR inside the frame'}</p>
      {feedback ? <p role="status" className="absolute inset-x-3 top-3 rounded-lg bg-black/75 px-3 py-2 text-sm font-semibold text-white [overflow-wrap:anywhere]">{feedback}</p> : null}
      {torch !== 'none' ? <button type="button" onClick={toggleTorch} aria-pressed={torch === 'on'} aria-label={torch === 'on' ? 'Turn the light off' : 'Turn the light on'} className="absolute bottom-2 right-2 grid h-11 w-11 place-items-center rounded-full bg-black/70 text-white focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white">{torch === 'on' ? <FlashlightOff className="h-5 w-5" aria-hidden="true"/> : <Flashlight className="h-5 w-5" aria-hidden="true"/>}</button> : null}
    </div> : null}
    {cameraError ? <div role="alert" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900"><RefreshCcw className="mt-0.5 h-4 w-4 shrink-0"/>{cameraError}</div> : null}
    {lastPayload && !cameraOpen ? <p className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ink-4)]"><CheckCircle2 className="h-3.5 w-3.5 text-emerald-600"/>Last scan captured securely. The full encoded value is not repeated on screen.</p> : null}
  </div>;
}

import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Button, Chip, Field, PageHeader } from '@sms/ui';
import { api } from '../api';
import { errorText, useSchool } from '../school';

interface ScanResult {
  student: string;
  className: string | null;
  status: 'present' | 'late' | 'absent';
  already: boolean;
}

/**
 * Gate check-in from a phone: scan a QR code on the student's card with the camera, or type the
 * admission or card number. A keyboard-wedge reader also lands in the box. Needs a connection.
 */
export function Scan() {
  const { school } = useSchool();
  const [code, setCode] = useState('');
  const [log, setLog] = useState<(ScanResult & { code: string; at: string })[]>([]);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const lastCode = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const mark = useMutation({
    mutationFn: (value: string) => api<ScanResult>(`/schools/${school.id}/scan`, { method: 'POST', body: { code: value } }),
    onSuccess: (res, value) => setLog((l) => [{ ...res, code: value, at: new Date().toLocaleTimeString() }, ...l].slice(0, 20)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!code.trim()) return;
    mark.mutate(code.trim());
    setCode('');
  }

  useEffect(() => {
    if (!scanning) return;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let cancelled = false;
    (async () => {
      try {
        const Detector = (window as { BarcodeDetector?: new (opts: { formats: string[] }) => { detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]> } }).BarcodeDetector;
        if (!Detector) throw new Error('This browser cannot scan with the camera. Type the number instead.');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (cancelled || !videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        const detector = new Detector({ formats: ['qr_code', 'code_128'] });
        timer = setInterval(async () => {
          if (!videoRef.current) return;
          const found = await detector.detect(videoRef.current).catch(() => []);
          const raw = found[0]?.rawValue?.trim();
          // The same card stays in front of the camera for a while: mark it once per few seconds.
          if (raw && (raw !== lastCode.current.code || Date.now() - lastCode.current.at > 4000)) {
            lastCode.current = { code: raw, at: Date.now() };
            mark.mutate(raw);
          }
        }, 600);
      } catch (err) {
        setCameraError((err as Error).message);
        setScanning(false);
      }
    })();
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanning]);

  const TONE = { present: 'ok', late: 'warn', absent: 'danger' } as const;

  return (
    <div style={{ maxWidth: 560, width: '100%', margin: '0 auto' }} className="stack">
      <div>
        <Link to="/attendance" style={{ textDecoration: 'none' }}>← Attendance</Link>
        <PageHeader title="Scan at the gate" subtitle="Students are marked present, or late after the school's cut-off." />
      </div>
      <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={submit}>
        <div style={{ flex: 1 }}>
          <Field label="Admission or card number" placeholder="2026/0001" value={code} onChange={(e) => setCode(e.target.value)} autoFocus autoComplete="off" />
        </div>
        <Button type="submit" disabled={mark.isPending} style={{ minHeight: 44 }}>Mark</Button>
        <Button variant="secondary" onClick={() => { setCameraError(null); setScanning((v) => !v); }} style={{ minHeight: 44 }}>
          {scanning ? 'Stop camera' : 'Use camera'}
        </Button>
      </form>
      {cameraError && <Alert tone="warn">{cameraError}</Alert>}
      {scanning && <video ref={videoRef} muted playsInline style={{ width: '100%', borderRadius: 12, background: '#000' }} />}
      {mark.error && <Alert>{errorText(mark.error)}</Alert>}
      <div className="stack" style={{ gap: 8 }} aria-live="polite">
        {log.map((entry, i) => (
          <div key={`${entry.code}:${entry.at}:${i}`} className="card row" style={{ padding: '10px 14px' }}>
            <div style={{ flex: 1 }}>
              <strong>{entry.student}</strong>
              <div className="muted" style={{ fontSize: 12 }}>{[entry.className, entry.code, entry.at].filter(Boolean).join(' · ')}</div>
            </div>
            <Chip tone={TONE[entry.status]}>{entry.already ? `Already ${entry.status}` : entry.status}</Chip>
          </div>
        ))}
        {log.length === 0 && <p className="muted">Scans appear here, newest first.</p>}
      </div>
    </div>
  );
}

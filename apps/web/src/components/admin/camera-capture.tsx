import { Camera, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const CAMERA_TIMEOUT_MS = 10_000;

/**
 * Full-screen camera viewfinder that captures one JPEG photo, e.g. a customer's
 * payment screen as proof. Prefers the back camera on phones; on desktops it uses
 * the webcam. Calls `onUnavailable` when the browser has no camera access, so the
 * caller can fall back to a native `capture` file input.
 */
export function CameraCapture({
  onCapture,
  onClose,
  onUnavailable,
}: {
  onCapture: (file: File) => void;
  onClose: () => void;
  onUnavailable: (message: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [facingMode, setFacingMode] = useState<"environment" | "user">("environment");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let stream: MediaStream | undefined;
    let cancelled = false;
    setReady(false);

    if (!navigator.mediaDevices?.getUserMedia) {
      onUnavailable("Browser ini tidak mendukung kamera langsung.");
      return;
    }
    // A stuck camera driver can leave getUserMedia pending forever; give up after a while.
    const timeout = window.setTimeout(() => {
      cancelled = true;
      onUnavailable("Kamera tidak merespons.");
    }, CAMERA_TIMEOUT_MS);
    navigator.mediaDevices
      .getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      })
      .then(async (media) => {
        window.clearTimeout(timeout);
        if (cancelled) {
          for (const track of media.getTracks()) track.stop();
          return;
        }
        stream = media;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = media;
        await video.play().catch(() => {});
        setReady(true);
      })
      .catch((error: unknown) => {
        window.clearTimeout(timeout);
        if (cancelled) return;
        const denied = error instanceof DOMException && error.name === "NotAllowedError";
        onUnavailable(
          denied
            ? "Izin kamera ditolak. Izinkan kamera di browser atau unggah file."
            : "Kamera tidak bisa dibuka.",
        );
      });

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      for (const track of stream?.getTracks() ?? []) track.stop();
    };
  }, [facingMode, onUnavailable]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const capture = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
        onCapture(new File([blob], `bukti-bayar-${stamp}.jpg`, { type: "image/jpeg" }));
      },
      "image/jpeg",
      0.85,
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Ambil foto bukti bayar"
      className="fixed inset-0 z-50 flex flex-col bg-ink print:hidden"
    >
      <div className="flex items-center justify-between px-4 py-3 text-vanilla">
        <p className="text-sm font-bold">Arahkan kamera ke bukti bayar</p>
        <button
          type="button"
          aria-label="Tutup kamera"
          onClick={onClose}
          className="flex size-10 items-center justify-center rounded-full transition-colors hover:bg-white/10"
        >
          <X aria-hidden className="size-5" />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        <video ref={videoRef} playsInline muted className="max-h-full max-w-full object-contain" />
        {!ready && <p className="absolute text-sm text-vanilla/80">Membuka kamera…</p>}
      </div>
      <div className="flex items-center justify-center gap-6 px-4 py-5">
        <button
          type="button"
          aria-label="Ganti kamera"
          onClick={() => setFacingMode((mode) => (mode === "environment" ? "user" : "environment"))}
          className="flex size-11 items-center justify-center rounded-full bg-white/10 text-vanilla transition-colors hover:bg-white/20"
        >
          <RefreshCw aria-hidden className="size-5" />
        </button>
        <button
          type="button"
          aria-label="Ambil foto"
          disabled={!ready}
          onClick={capture}
          className="flex size-16 items-center justify-center rounded-full border-4 border-vanilla bg-ube-pop text-vanilla transition-colors hover:bg-deep-ube disabled:opacity-50"
        >
          <Camera aria-hidden className="size-6" />
        </button>
        <span aria-hidden className="size-11" />
      </div>
    </div>
  );
}

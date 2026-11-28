/**
 * Rear-camera feed shown behind the transparent sky canvas ("AR" mode).
 *
 * Alignment depends on the virtual camera's field of view matching the real one.
 * Browsers don't expose the lens FOV, so we take the FOV across the *long side* of the
 * camera image as a setting (default ~64°, typical for phone main cameras) and work out
 * what the screen actually shows after `object-fit: cover` cropping.
 */
export class CameraFeed {
  private stream: MediaStream | null = null;

  constructor(private video: HTMLVideoElement) {}

  get active() {
    return this.stream != null;
  }

  async start(): Promise<void> {
    if (this.stream) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera not available in this browser');
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    this.video.srcObject = this.stream;
    this.video.hidden = false;
    await this.video.play().catch(() => undefined);
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.video.hidden = true;
  }

  /**
   * Vertical FOV (degrees) of what's visible on a screen of cssW×cssH, given the camera's
   * FOV across the long side of its image.
   */
  screenVerticalFov(longSideFovDeg: number, cssW: number, cssH: number): number {
    let vw = this.video.videoWidth;
    let vh = this.video.videoHeight;
    if (!vw || !vh) {
      // Assume a 16:9 feed matching the screen's orientation until metadata arrives.
      vw = cssW >= cssH ? 16 : 9;
      vh = cssW >= cssH ? 9 : 16;
    }
    return screenVerticalFov(longSideFovDeg, vw, vh, cssW, cssH);
  }
}

/** Pure version for testing. */
export function screenVerticalFov(longSideFovDeg: number, vw: number, vh: number, cssW: number, cssH: number) {
  const DEG = Math.PI / 180;
  const tanLong = Math.tan((longSideFovDeg * DEG) / 2);
  // Half-FOV tangents across the video's height.
  const tanVideoV = vh >= vw ? tanLong : (tanLong * vh) / vw;
  // object-fit: cover scales the video so it fills the screen; the visible fraction of
  // its height is cssH / (vh * scale).
  const scale = Math.max(cssW / vw, cssH / vh);
  const visibleFrac = cssH / (vh * scale);
  return (2 * Math.atan(tanVideoV * visibleFrac)) / DEG;
}

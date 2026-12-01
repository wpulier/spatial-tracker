export interface WebcamDeviceOption {
  deviceId: string;
  label: string;
}

export async function listVideoInputDevices(): Promise<WebcamDeviceOption[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
    return [];
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === "videoinput")
      .map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label || `Camera ${i + 1}`,
      }));
  } catch {
    return [];
  }
}

/**
 * Picks a room/built-in camera by default so opening the Spatial Tracker never
 * hijacks a secondary Continuity iPhone mounted on another optical instrument,
 * while still letting the user explicitly pick any camera from the dropdown.
 */
export function pickPreferredRoomCameraId(devices: WebcamDeviceOption[]): string | undefined {
  if (devices.length === 0) return undefined;
  const builtInOrWebcam = devices.find(
    (d) =>
      d.deviceId &&
      /facetime|built-in|webcam|logitech|brio|c920|studio display|usb/i.test(d.label) &&
      !/iphone|continuity|desk view/i.test(d.label),
  );
  if (builtInOrWebcam) return builtInOrWebcam.deviceId;
  const nonContinuity = devices.find(
    (d) => d.deviceId && !/iphone|continuity/i.test(d.label),
  );
  return nonContinuity?.deviceId ?? devices[0]?.deviceId;
}

export async function startWebcamStream(deviceId?: string): Promise<{
  stream: MediaStream;
  label: string;
  deviceId: string;
  devices: WebcamDeviceOption[];
}> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Browser camera API (getUserMedia) is unavailable in this environment.");
  }

  let requestedId = deviceId?.trim() || undefined;
  if (!requestedId) {
    const initial = await listVideoInputDevices();
    requestedId = pickPreferredRoomCameraId(initial);
  }

  const constraints: MediaStreamConstraints = {
    video: requestedId
      ? {
          deviceId: { exact: requestedId },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 60 },
        }
      : {
          facingMode: { ideal: "user" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 60 },
        },
    audio: false,
  };

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch {
    // Fallback without exact deviceId or fps hints if OS rotated IDs or device is lower-fps
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    }
  }

  const devices = await listVideoInputDevices();
  const track = stream.getVideoTracks()[0];
  const activeId = track?.getSettings().deviceId ?? requestedId ?? "";
  const label = track?.label || "Room Webcam";
  return { stream, label, deviceId: activeId, devices };
}

export function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // ignore
    }
  }
}

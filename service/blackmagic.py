"""Standalone Blackmagic SRT + low-delay FFmpeg ingest & REST controller for the Spatial Perception Router.

Strictly isolated from any secondary camera bridge:
- Default SRT UDP port: 9720
- Default Settings XML HTTP port: 8772 (serves /00-Tracker-XX-YY.xml)
- Platform name: "Tracker SRT"
- Remembered phone state: .local-data/tracker-blackmagic-phone.json
- Proven low-delay FFmpeg pipeline (-nostdin -fflags nobuffer+discardcorrupt -flags low_delay
  -thread_type slice -probesize 200000 -analyzeduration 400000 -an -sws_flags fast_bilinear
  -fps_mode passthrough -flush_packets 1) with unbuffered OS pipe reads (`os.read`).
- Multi-layer discovery (explicit IP -> USB Hotspot -> remembered IP -> parallel ARP :4444 ->
  streaming early-exit Bonjour -> /24 subnet scan) with on-demand active leasing so background
  router startup never hijacks an iPhone used by another app until Blackmagic mode is active.
- Enforces unsafe-quality guardrails ("Microscope", "Steady", "Steady low latency") so
  Blackmagic Camera 3.5+ never crashes on stream start.
"""
from __future__ import annotations

from collections import deque
from concurrent.futures import ThreadPoolExecutor
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import shutil
import socket
import ssl
import subprocess
import threading
import time
from typing import Callable
import urllib.parse
import uuid
from xml.sax.saxutils import escape

PLATFORM_NAME = "Tracker SRT"
PLATFORM_NAMES = ("Tracker SRT", "Spatial Tracker SRT", "Spatial Tracker")
SETTINGS_FILENAME = "00-Tracker-Mac.xml"
SERVER_WIFI = "Tracker Mac (Wi-Fi)"
SERVER_AUTO = "Tracker Mac (Auto)"
SERVER_USB = "Tracker Mac (USB)"

# Stream qualities proven to crash Blackmagic Camera 3.5+ on stream start.
UNSAFE_QUALITIES = ("Microscope", "Steady", "Steady low latency")
STREAM_QUALITY = "Standard"
STREAM_CONFIGS = (("2160p", 20_000_000), ("1080p", 8_000_000), ("720p", 4_000_000))
STREAM_FPS = ("24", "25", "30", "50", "60")

USB_PHONE_HOST = "172.20.10.1"
USB_NETWORK = ipaddress.ip_network("172.20.10.0/28")
USB_HOSTS = tuple(f"172.20.10.{n}" for n in range(2, 15))

API_PATH = "/control/api/v1"
TIMEOUT_S = 3.0
PROBE_TIMEOUT_S = 1.25
TCP_PROBE_TIMEOUT_S = 0.45


def _ifconfig_ipv4s() -> list[str]:
    try:
        out = subprocess.run(["ifconfig"], capture_output=True, text=True, timeout=3, check=False).stdout
    except (OSError, subprocess.TimeoutExpired):
        return []
    return [m.group(1) for m in re.finditer(r"inet (\d+\.\d+\.\d+\.\d+)", out)]


def lan_address() -> str | None:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("192.0.2.1", 9))
            address = probe.getsockname()[0]
        ip = ipaddress.ip_address(address)
        if not ip.is_loopback and not ip.is_link_local and ip not in USB_NETWORK:
            return address
    except (OSError, ValueError):
        pass
    for raw in _ifconfig_ipv4s():
        try:
            ip = ipaddress.ip_address(raw)
        except ValueError:
            continue
        if ip.is_private and not ip.is_loopback and not ip.is_link_local and ip not in USB_NETWORK:
            return raw
    return None


def usb_address() -> str | None:
    for raw in _ifconfig_ipv4s():
        try:
            addr = ipaddress.ip_address(raw)
        except ValueError:
            continue
        if addr in USB_NETWORK and str(addr) != USB_PHONE_HOST:
            return str(addr)
    return None


_LOCAL_HOST_CACHE: str | None = None


def local_hostname() -> str | None:
    """Return this Mac's stable mDNS `.local` hostname, immune to Wi-Fi DHCP IP changes."""
    global _LOCAL_HOST_CACHE
    if _LOCAL_HOST_CACHE is not None:
        return _LOCAL_HOST_CACHE or None
    name = ""
    try:
        out = subprocess.run(
            ["scutil", "--get", "LocalHostName"],
            capture_output=True,
            text=True,
            timeout=1.5,
            check=False,
        ).stdout.strip()
        if out:
            name = f"{out}.local"
    except (OSError, subprocess.TimeoutExpired):
        pass
    if not name:
        try:
            raw = socket.gethostname().strip()
            if raw:
                name = raw if raw.endswith(".local") else f"{raw}.local"
        except OSError:
            pass
    _LOCAL_HOST_CACHE = name
    return name or None


_FFMPEG_CACHE: dict[str, str | None] = {}


def ffmpeg_supports_srt(binary: str) -> bool:
    """Verify binary lists the exact `srt` protocol (never fooled by `srtp`)."""
    try:
        proc = subprocess.run(
            [binary, "-hide_banner", "-protocols"],
            capture_output=True,
            text=True,
            timeout=2.5,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    combined = f"{proc.stdout or ''}\n{proc.stderr or ''}"
    return bool(re.search(r"^\s+srt\s*$", combined, re.MULTILINE))


def find_srt_ffmpeg(force_refresh: bool = False) -> str | None:
    env_override = os.environ.get("SPATIAL_TRACKER_FFMPEG") or os.environ.get("TELESCOPE_FFMPEG") or ""
    if not force_refresh and env_override in _FFMPEG_CACHE and _FFMPEG_CACHE[env_override]:
        return _FFMPEG_CACHE[env_override]

    candidates = [
        env_override or None,
        "/Applications/HookeUI.app/Contents/Helpers/ffmpeg",
        "/Applications/HookeUI Beta.app/Contents/Helpers/ffmpeg",
        "/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg",
        shutil.which("ffmpeg"),
        "/opt/homebrew/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
    ]
    seen: set[str] = set()
    for path in candidates:
        if not path or path in seen:
            continue
        seen.add(path)
        if not os.path.isfile(path):
            continue
        if ffmpeg_supports_srt(path):
            _FFMPEG_CACHE[env_override] = path
            return path

    _FFMPEG_CACHE[env_override] = None
    return None


def _extract_host_from_url(url: str | None) -> str | None:
    if not url:
        return None
    try:
        return urllib.parse.urlsplit(url).hostname
    except ValueError:
        return None


def build_tracker_platform_xml(
    wifi_ip_or_addrs: str | dict[str, str | None] | None,
    srt_port: int = 9720,
) -> str:
    """Blackmagic Camera 3.5+ streaming XML for Tracker SRT (`Standard` quality, 2160p/1080p/720p).

    Includes:
    - Current Wi-Fi IP (`Tracker Mac (Wi-Fi)`) for instant zero-DNS connect
    - Stable mDNS `.local` hostname (`Tracker Mac (Auto)`) so DHCP IP changes never require re-import
    - Full USB Personal Hotspot range (`Tracker Mac (USB) .2-.14`)
    """
    if isinstance(wifi_ip_or_addrs, dict):
        wifi_url = wifi_ip_or_addrs.get("wifi")
    elif isinstance(wifi_ip_or_addrs, str) and wifi_ip_or_addrs.strip():
        raw = wifi_ip_or_addrs.strip()
        wifi_url = raw if raw.startswith("srt://") else f"srt://{raw}:{srt_port}"
    else:
        wifi_url = None

    mdns = local_hostname()
    listed: list[tuple[str, str | None]] = [
        (SERVER_WIFI, wifi_url),
        (SERVER_AUTO, f"srt://{mdns}:{srt_port}" if mdns else None),
    ] + [
        (f"{SERVER_USB} .{host.rsplit('.', 1)[1]}", f"srt://{host}:{srt_port}")
        for host in USB_HOSTS
    ]
    servers = "".join(
        f"\n            <server>\n                <name>{escape(name)}</name>\n"
        f"                <url>{escape(url)}</url>\n            </server>"
        for name, url in listed
        if url
    )
    configs = "".join(
        f'\n                <config resolution="{resolution}" fps="{fps}">\n'
        f"                    <bitrate>{bitrate}</bitrate>\n"
        f"                    <audio-bitrate>128000</audio-bitrate>\n"
        "                    <keyframe-interval>1</keyframe-interval>\n"
        "                </config>"
        for resolution, bitrate in STREAM_CONFIGS
        for fps in STREAM_FPS
    )
    return (
        '<?xml version="1.0" encoding="UTF-8" ?>\n<streaming>\n    <service>\n'
        f"        <name>{escape(PLATFORM_NAME)}</name>\n"
        f"        <servers>{servers}\n        </servers>\n"
        f"        <profiles>\n            <profile>\n                <name>{STREAM_QUALITY}</name>"
        f"{configs}\n            </profile>\n        </profiles>\n    </service>\n</streaming>\n"
    )


def _ssl_context() -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return ctx


def _resolve_ipv4(host: str) -> str | None:
    cleaned = (host or "").strip()
    if not cleaned:
        return None
    try:
        ip = ipaddress.ip_address(cleaned)
        return str(ip) if isinstance(ip, ipaddress.IPv4Address) else None
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(cleaned, None, socket.AF_INET, socket.SOCK_STREAM)
        for info in infos:
            addr = info[4][0]
            if addr:
                return str(addr)
    except OSError:
        pass
    return None


def _tcp_port_open(host: str, port: int, timeout: float = TCP_PROBE_TIMEOUT_S) -> bool:
    target = _resolve_ipv4(host) or host
    if not target:
        return False
    try:
        with socket.create_connection((target, port), timeout=timeout):
            return True
    except OSError:
        return False


def _arp_lan_neighbors(my_ip: str | None = None) -> list[str]:
    wifi_ip = my_ip or lan_address()
    if not wifi_ip:
        return []
    prefix = ".".join(wifi_ip.split(".")[:3]) + "."
    try:
        out = subprocess.run(["arp", "-a"], capture_output=True, text=True, timeout=1.5, check=False).stdout
    except (OSError, subprocess.TimeoutExpired):
        return []
    neighbors: list[str] = []
    seen: set[str] = set()
    for line in out.splitlines():
        if "(incomplete)" in line:
            continue
        m = re.search(r"\((\d+\.\d+\.\d+\.\d+)\)", line)
        if not m:
            continue
        ip = m.group(1)
        if not ip.startswith(prefix) or ip == wifi_ip or ip.endswith(".255") or ip.endswith(".0"):
            continue
        if ip not in seen:
            seen.add(ip)
            neighbors.append(ip)
    return neighbors


def discover_lan_port4444(timeout: float = 0.35, exclude: set[str] | None = None) -> list[str]:
    skip = set(exclude or ())
    neighbors = [ip for ip in _arp_lan_neighbors() if ip not in skip]
    if not neighbors:
        return []

    def check(ip: str) -> str | None:
        return ip if _tcp_port_open(ip, 4444, timeout=timeout) else None

    hits: list[str] = []
    with ThreadPoolExecutor(max_workers=min(32, max(4, len(neighbors)))) as pool:
        for ip in pool.map(check, neighbors):
            if ip:
                hits.append(ip)
    return hits


def discover_subnet_port4444(timeout: float = 0.28, exclude: set[str] | None = None) -> list[str]:
    wifi_ip = lan_address()
    if not wifi_ip:
        return []
    prefix = ".".join(wifi_ip.split(".")[:3]) + "."
    skip = set(exclude or ())
    skip.add(wifi_ip)
    targets = [f"{prefix}{n}" for n in range(1, 255) if f"{prefix}{n}" not in skip]

    def check(ip: str) -> str | None:
        return ip if _tcp_port_open(ip, 4444, timeout=timeout) else None

    hits: list[str] = []
    with ThreadPoolExecutor(max_workers=64) as pool:
        for ip in pool.map(check, targets):
            if ip:
                hits.append(ip)
    return hits


def normalize_phone_candidates(raw_host: str) -> list[tuple[str, str]]:
    cleaned = raw_host.strip().rstrip("/")
    if not cleaned:
        return []
    if "://" in cleaned:
        parts = urllib.parse.urlsplit(cleaned)
        host = parts.hostname or ""
        via = "usb" if host == USB_PHONE_HOST else "wifi"
        return [(cleaned, via)]
    host_only = cleaned.split(":", 1)[0]
    via = "usb" if host_only == USB_PHONE_HOST else "wifi"
    if ":" in cleaned:
        port = cleaned.rsplit(":", 1)[1]
        if port in ("80", "8080"):
            return [(f"http://{cleaned}", via), (f"https://{cleaned}", via)]
        return [(f"https://{cleaned}", via), (f"http://{cleaned}", via)]
    return [(f"https://{cleaned}:4444", via), (f"http://{cleaned}:80", via)]


def cadence_summary(times: list[float], now: float, window: float = 5.0) -> dict[str, object]:
    recent = [t for t in times if now - t <= window]
    if len(recent) < 2:
        return {
            "fps": 0.0,
            "p50Ms": None,
            "p95Ms": None,
            "maxGapMs": None,
            "gaps": 0,
            "even": False,
            "windowS": window,
        }
    gaps = sorted(1000.0 * (b - a) for a, b in zip(recent, recent[1:]))
    span = max(now - recent[0], recent[-1] - recent[0])
    fps = round((len(recent) - 1) / span, 1) if span > 0 else 0.0
    p95 = gaps[min(len(gaps) - 1, int(round(0.95 * (len(gaps) - 1))))]
    return {
        "fps": fps,
        "p50Ms": round(gaps[len(gaps) // 2], 1),
        "p95Ms": round(p95, 1),
        "maxGapMs": round(gaps[-1], 1),
        "gaps": sum(1 for g in gaps if g > 100.0),
        "even": fps >= 27.0 and p95 <= 50.0,
        "windowS": window,
    }


# ---------------------------------------------------------------------------
# Blackmagic Camera REST Client & Bonjour Discovery
# ---------------------------------------------------------------------------


class TrackerPhoneError(Exception):
    pass


class TrackerDiscoveryError(TrackerPhoneError):
    pass


class TrackerNeedsSettings(TrackerPhoneError):
    pass


def _run_for(command: list[str], seconds: float, stop_marker: str | None = None) -> str:
    try:
        proc = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    except OSError as exc:
        raise TrackerDiscoveryError(f"Camera discovery failed to start: {exc}") from exc
    timer = threading.Timer(seconds, proc.terminate)
    timer.start()
    lines: list[str] = []
    error = ""
    try:
        if stop_marker and proc.stdout is not None:
            for line in proc.stdout:
                lines.append(line)
                if stop_marker in line:
                    proc.terminate()
                    break
            try:
                _, error = proc.communicate(timeout=0.5)
            except subprocess.TimeoutExpired:
                proc.kill()
                _, error = proc.communicate()
            output = "".join(lines)
        else:
            output, error = proc.communicate()
    finally:
        timer.cancel()
    reported = (output or "") + (error or "")
    if any(code in reported for code in ("PolicyDenied", "NoAuth", "-65570", "-65555")):
        raise TrackerDiscoveryError(
            "Local Network access was refused by macOS. Allow Terminal / Node in System Settings > Privacy & Security > Local Network, or enter the iPhone IP directly."
        )
    if proc.returncode not in (0, -15, -9, None) and not output:
        raise TrackerDiscoveryError(
            f"Bonjour camera discovery exited unexpectedly (code {proc.returncode}). Check macOS Local Network permission or enter the iPhone IP directly."
        )
    return output or ""


def _resolve_bonjour_service(
    name: str,
    out: list[dict[str, str]],
    lock: threading.Lock,
    resolve_seconds: float = 3.0,
    found_event: threading.Event | None = None,
) -> None:
    try:
        resolved = _run_for(
            ["dns-sd", "-L", name, "_http._tcp", "local."],
            resolve_seconds,
            stop_marker="can be reached at",
        )
    except TrackerDiscoveryError:
        return
    if "capabilities=cameraControl" not in resolved:
        return
    reach = re.search(r"can be reached at (\S+?)\.?:(\d+)", resolved)
    if not reach:
        return
    host, port = reach.group(1).rstrip("."), reach.group(2)
    model = re.search(r"model=(.+?)(?: [a-z_]+=|$)", resolved)
    scheme = "http" if port in ("80", "8080") else "https"
    ipv4 = _resolve_ipv4(host)
    connect_host = ipv4 or host
    with lock:
        out.append(
            {
                "name": name,
                "host": host,
                "ipv4": ipv4 or "",
                "port": port,
                "base": f"{scheme}://{connect_host}:{port}",
                "model": model.group(1).replace("\\ ", " ") if model else "",
            }
        )
    if found_event is not None:
        found_event.set()


def discover_bonjour_phones(seconds: float = 4.5) -> list[dict[str, str]]:
    """Browse `_http._tcp` over Bonjour with streaming early-exit and macOS Local Network detection."""
    try:
        proc = subprocess.Popen(
            ["dns-sd", "-B", "_http._tcp", "local."],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
    except OSError as exc:
        raise TrackerDiscoveryError(f"Camera discovery failed to start: {exc}") from exc

    phones: list[dict[str, str]] = []
    lock = threading.Lock()
    found_event = threading.Event()
    seen_names: set[str] = set()
    threads: list[threading.Thread] = []
    raw_lines: list[str] = []

    def stop_proc() -> None:
        try:
            proc.terminate()
        except OSError:
            pass

    timer = threading.Timer(seconds, stop_proc)
    timer.start()
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            raw_lines.append(line)
            match = re.search(r"\bAdd\s+\d+\s+\d+\s+local\.\s+_http\._tcp\.\s+(.+)$", line)
            if match:
                name = match.group(1).strip()
                if name and name not in seen_names and len(seen_names) < 24:
                    seen_names.add(name)
                    t = threading.Thread(
                        target=_resolve_bonjour_service,
                        args=(name, phones, lock, 3.0, found_event),
                        daemon=True,
                    )
                    t.start()
                    threads.append(t)
            if found_event.is_set():
                stop_proc()
                break
        try:
            _, error = proc.communicate(timeout=0.5)
        except subprocess.TimeoutExpired:
            proc.kill()
            _, error = proc.communicate()
    finally:
        timer.cancel()

    reported = "".join(raw_lines) + (error or "")
    if any(code in reported for code in ("PolicyDenied", "NoAuth", "-65570", "-65555")):
        raise TrackerDiscoveryError(
            "Local Network access was refused by macOS. Allow Terminal / Node in System Settings > Privacy & Security > Local Network, or enter the iPhone IP directly."
        )
    if proc.returncode not in (0, -15, -9, None) and not raw_lines:
        raise TrackerDiscoveryError(
            f"Bonjour camera discovery failed (code {proc.returncode}). Check macOS Local Network permission or enter the iPhone IP directly."
        )

    deadline = time.monotonic() + (0.6 if found_event.is_set() else 3.2)
    for t in threads:
        rem = max(0.05, deadline - time.monotonic())
        t.join(timeout=rem)
        if found_event.is_set() and phones:
            break
    return phones


class TrackerPhone:
    QUIET_AFTER_FAILURE_S = 4.0

    def __init__(
        self,
        base: str,
        name: str = "",
        via: str = "wifi",
        timeout: float = TIMEOUT_S,
        retries: int = 2,
    ) -> None:
        self.base = base.rstrip("/")
        self.app_version: str | None = None
        parts = urllib.parse.urlsplit(self.base)
        self.name = name or parts.hostname or "iPhone"
        self.via = via
        self._secure = parts.scheme == "https"
        self._host = parts.hostname or ""
        self._port = parts.port or (443 if self._secure else 80)
        self._timeout = float(timeout)
        self._retries = max(1, int(retries))
        self._context = _ssl_context() if self._secure else None
        self._conn: http.client.HTTPConnection | None = None
        self._lock = threading.Lock()
        self._quiet_until = 0.0

    def set_normal_timeouts(self) -> None:
        self._timeout = TIMEOUT_S
        self._retries = 2

    def _connect(self) -> http.client.HTTPConnection:
        if self._conn is None:
            connect_host = _resolve_ipv4(self._host) or self._host
            if self._secure:
                self._conn = http.client.HTTPSConnection(
                    connect_host, self._port, timeout=self._timeout, context=self._context
                )
            else:
                self._conn = http.client.HTTPConnection(
                    connect_host, self._port, timeout=self._timeout
                )
        return self._conn

    def close(self) -> None:
        with self._lock:
            if self._conn is not None:
                self._conn.close()
                self._conn = None

    def _request(
        self,
        method: str,
        path: str,
        body: object = None,
        content_type: str = "application/json",
    ):
        data = None
        if body is not None:
            data = (
                body.encode("utf-8")
                if isinstance(body, str)
                else json.dumps(body).encode("utf-8")
            )
        headers = {"Content-Type": content_type} if data is not None else {}
        with self._lock:
            if time.monotonic() < self._quiet_until:
                raise TrackerPhoneError("Phone did not answer a moment ago")
            for attempt in range(1, self._retries + 1):
                try:
                    conn = self._connect()
                    conn.request(method, f"{API_PATH}{path}", body=data, headers=headers)
                    resp = conn.getresponse()
                    raw, status = resp.read(), resp.status
                    break
                except (http.client.HTTPException, OSError, TimeoutError) as exc:
                    if self._conn is not None:
                        self._conn.close()
                    self._conn = None
                    if attempt == self._retries:
                        self._quiet_until = time.monotonic() + self.QUIET_AFTER_FAILURE_S
                        raise TrackerPhoneError(f"Phone did not answer ({exc})") from None
        text = raw.decode("utf-8", "replace")
        try:
            value = json.loads(text) if text.strip() else None
        except ValueError:
            value = text
        if status >= 400:
            msg = value.get("message") if isinstance(value, dict) else text[:120]
            raise TrackerPhoneError(f"{method} {path}: {status} {msg}")
        return value

    def get(self, path: str):
        value = self._request("GET", path)
        if path == "/system/product" and isinstance(value, dict):
            self.app_version = str(value.get("softwareVersion") or "")
        return value

    def put(self, path: str, body: object = None, content_type: str = "application/json"):
        return self._request("PUT", path, body if body is not None else "", content_type)

    def status(self, full: bool = True, previous: dict | None = None) -> dict[str, object]:
        def read(path: str):
            try:
                return self.get(path)
            except TrackerPhoneError:
                return None

        previous = previous or {}
        product = read("/system/product") or {}
        if not product:
            return {"reachable": False, "checkedAt": time.time()}
        if not full and previous.get("reachable"):
            stream = read("/livestreams/0") or {}
            return {
                **previous,
                "streaming": stream.get("status") == "Streaming",
                "streamStatus": stream.get("status"),
                "bitrate": stream.get("bitrate"),
                "checkedAt": time.time(),
            }
        power = read("/camera/power") or {}
        form = read("/system/format") or {}
        ae = read("/video/autoExposure") or {}
        iso = read("/video/iso") or {}
        shutter = read("/video/shutter") or {}
        wb = read("/video/whiteBalance") or {}
        stream = read("/livestreams/0") or {}
        platform = read("/livestreams/0/activePlatform") or {}
        zoom = read("/lens/zoom") or {}
        ois = read("/lens/opticalImageStabilization") or {}
        af = read("/lens/focus/autoFocus") or {}
        batteries = power.get("batteries") or [{}]
        return {
            "reachable": True,
            "name": product.get("deviceName") or self.name,
            "model": product.get("productName"),
            "app": product.get("softwareVersion"),
            "via": self.via,
            "battery": batteries[0].get("chargeRemainingPercent") if isinstance(batteries, list) and batteries else None,
            "fps": form.get("frameRate"),
            "autofocus": bool(af.get("enabled")) if af else None,
            "autoExposure": ae.get("mode"),
            "iso": iso.get("iso"),
            "shutter": shutter.get("shutterSpeed"),
            "whiteBalance": wb.get("whiteBalance"),
            "focalLength": zoom.get("focalLength"),
            "stabilization": next((v for v in ois.values() if isinstance(v, bool)), None),
            "streaming": stream.get("status") == "Streaming",
            "streamStatus": stream.get("status"),
            "bitrate": stream.get("bitrate"),
            "platform": platform.get("platform"),
            "server": platform.get("server"),
            "quality": platform.get("quality"),
            "checkedAt": time.time(),
        }

    # --- Proven safe Blackmagic Camera 3.5+ controls ---
    def set_autofocus(self, on: bool) -> None:
        self.put("/lens/focus/autoFocus", {"enabled": bool(on)})

    def focus_once(self, x: float = 0.5, y: float = 0.5) -> None:
        cx = max(0.0, min(1.0, float(x)))
        cy = max(0.0, min(1.0, float(y)))
        self.put("/lens/focus/doAutoFocus", {"position": {"x": cx, "y": cy}})

    def set_auto_exposure(self, on: bool) -> None:
        ae = self.get("/video/autoExposure") or {}
        self.put("/video/autoExposure", {"mode": "Continuous" if on else "Off", "type": ae.get("type", "")})

    def set_iso(self, iso: int) -> None:
        supported = (self.get("/video/supportedISOs") or {}).get("supportedISOs") or []
        val = min(supported, key=lambda opt: abs(float(opt) - int(iso))) if supported else int(iso)
        self.put("/video/iso", {"iso": int(val)})

    def set_shutter(self, speed: int) -> None:
        supported = (self.get("/video/supportedShutters") or {}).get("shutterSpeeds") or []
        val = min(supported, key=lambda opt: abs(float(opt) - int(speed))) if supported else int(speed)
        self.put("/video/shutter", {"shutterSpeed": int(val)})

    def set_white_balance(self, kelvin: int) -> None:
        self.put("/video/whiteBalance", {"whiteBalance": max(2500, min(10000, int(kelvin)))})

    def set_lens(self, focal_length: int) -> None:
        self.put("/lens/zoom", {"focalLength": int(focal_length)})

    def set_stabilization(self, on: bool) -> None:
        cur = self.get("/lens/opticalImageStabilization") or {}
        key = next((k for k, v in cur.items() if isinstance(v, bool)), "enabled")
        self.put("/lens/opticalImageStabilization", {**cur, key: bool(on)})

    @staticmethod
    def _match_server(servers: dict[str, str], target_url: str) -> str | None:
        wanted = urllib.parse.urlsplit(target_url)
        if not wanted.hostname:
            return None
        endpoint = (wanted.scheme, wanted.hostname.lower(), wanted.port)
        # 1. Exact IP / host + port match first (zero DNS lookup)
        for name, url in servers.items():
            try:
                cand = urllib.parse.urlsplit(url)
                if (cand.scheme, (cand.hostname or "").lower(), cand.port) == endpoint:
                    return name
            except ValueError:
                continue
        # 2. Fallback for Wi-Fi: match this Mac's stable `.local` hostname on the exact SRT port
        if wanted.hostname != USB_PHONE_HOST and not wanted.hostname.startswith("172.20.10."):
            mdns = (local_hostname() or "").lower()
            if mdns:
                mdns_endpoint = (wanted.scheme, mdns, wanted.port)
                for name, url in servers.items():
                    try:
                        cand = urllib.parse.urlsplit(url)
                        if (cand.scheme, (cand.hostname or "").lower(), cand.port) == mdns_endpoint:
                            return name
                    except ValueError:
                        continue
        return None

    def _platform_details(self, name: str) -> tuple[dict[str, str], list[str]]:
        platform = self.get(f"/livestreams/platforms/{urllib.parse.quote(name)}") or {}
        servers = {
            str(s.get("server")): str(s.get("url"))
            for s in (platform.get("servers") or [])
            if s.get("server") and s.get("url")
        }
        profiles = [
            str(p.get("profile"))
            for p in (platform.get("profiles") or [])
            if isinstance(p, dict) and p.get("profile")
        ]
        return servers, profiles

    def _find_platform(
        self, target_url: str | None = None
    ) -> tuple[str | None, dict[str, str], str | None, list[str], list[str]]:
        checked: set[str] = set()
        first_nonempty: tuple[str | None, dict[str, str], list[str]] = (None, {}, [])
        seen_urls: list[str] = []

        for name in PLATFORM_NAMES:
            checked.add(name)
            try:
                servers, profiles = self._platform_details(name)
            except TrackerPhoneError:
                continue
            if not servers:
                continue
            if first_nonempty[0] is None:
                first_nonempty = (name, servers, profiles)
            seen_urls.extend(servers.values())
            if target_url is None:
                return name, servers, next(iter(servers), None), seen_urls, profiles
            matched = self._match_server(servers, target_url)
            if matched:
                return name, servers, matched, seen_urls, profiles

        try:
            listing = self.get("/livestreams/platforms")
            names: list[str] = []
            if isinstance(listing, dict):
                raw = listing.get("platforms") or listing.get("names") or []
                names = [str(p.get("name") if isinstance(p, dict) else p) for p in raw]
            elif isinstance(listing, list):
                names = [str(p.get("name") if isinstance(p, dict) else p) for p in listing]
            for name in names:
                if not name or name in checked:
                    continue
                checked.add(name)
                try:
                    servers, profiles = self._platform_details(name)
                except TrackerPhoneError:
                    continue
                if not servers:
                    continue
                if first_nonempty[0] is None:
                    first_nonempty = (name, servers, profiles)
                seen_urls.extend(servers.values())
                if target_url is None:
                    return name, servers, next(iter(servers), None), seen_urls, profiles
                matched = self._match_server(servers, target_url)
                if matched:
                    return name, servers, matched, seen_urls, profiles
        except TrackerPhoneError:
            pass

        return first_nonempty[0], first_nonempty[1], None, seen_urls, first_nonempty[2]

    def _refuse_unsafe_quality(self, quality: str | None = None) -> None:
        if quality is None:
            quality = (self.get("/livestreams/0/activePlatform") or {}).get("quality")
        if quality in UNSAFE_QUALITIES:
            raise TrackerPhoneError(
                f"Stream quality {quality!r} crashes Blackmagic Camera on start. "
                f"Select {STREAM_QUALITY!r} in Blackmagic Camera (Settings > Live Stream > Quality)."
            )

    def stream_to(
        self,
        link: str,
        addresses: dict[str, str | None],
        force_restart: bool = False,
    ) -> list[str]:
        target_url = addresses.get(link)
        if not target_url:
            raise TrackerPhoneError("USB hotspot link is not up" if link == "usb" else "Mac has no Wi-Fi address")
        platform_name, _servers, server_name, seen_urls, valid_profiles = self._find_platform(target_url)
        if not platform_name or not server_name:
            target_host = urllib.parse.urlsplit(target_url).hostname or target_url
            target_port = urllib.parse.urlsplit(target_url).port
            saved_matching_port = [
                urllib.parse.urlsplit(u).hostname
                for u in seen_urls
                if u.startswith("srt://")
                and urllib.parse.urlsplit(u).port == target_port
                and not u.startswith("srt://172.20.10.")
            ]
            if link == "wifi" and saved_matching_port:
                raise TrackerNeedsSettings(
                    f"This Mac's Wi-Fi IP is {target_host} (Tracker SRT has {saved_matching_port[0]}). Scan the QR code once to update stream settings."
                )
            raise TrackerNeedsSettings(
                f"Blackmagic Camera does not have the Tracker SRT (:9720) profile for this Mac ({target_host}) yet. Scan the QR code once to import it."
            )
        steps: list[str] = []
        current = self.get("/livestreams/0/activePlatform") or {}
        current_quality = current.get("quality")
        safe_default = (
            STREAM_QUALITY
            if (not valid_profiles or STREAM_QUALITY in valid_profiles)
            else next((p for p in valid_profiles if p not in UNSAFE_QUALITIES), STREAM_QUALITY)
        )
        quality_invalid_for_platform = bool(valid_profiles and current_quality not in valid_profiles)
        if current.get("platform") == platform_name and not quality_invalid_for_platform:
            quality = current_quality or safe_default
        else:
            quality = (
                safe_default
                if (not current_quality or current_quality in UNSAFE_QUALITIES or quality_invalid_for_platform)
                else current_quality
            )
        needs_active_put = (
            current.get("platform") != platform_name
            or current.get("server") != server_name
            or (quality_invalid_for_platform and quality != current_quality)
        )
        if needs_active_put:
            self.put(
                "/livestreams/0/activePlatform",
                {"platform": platform_name, "server": server_name, "quality": quality},
            )
            steps.append(f"streaming to {server_name}")
            if (self.get("/livestreams/0") or {}).get("status") in ("Streaming", "Connecting", "Interrupted"):
                self.put("/livestreams/0/stop")
                time.sleep(0.8)
        status_now = (self.get("/livestreams/0") or {}).get("status")
        if force_restart and status_now in ("Streaming", "Connecting", "Interrupted"):
            self._refuse_unsafe_quality(quality)
            self.put("/livestreams/0/stop")
            time.sleep(0.8)
            self.put("/livestreams/0/start")
            steps.append("stream restarted")
        elif status_now not in ("Streaming", "Connecting"):
            self._refuse_unsafe_quality(quality)
            self.put("/livestreams/0/start")
            steps.append("stream started")
        return steps

    def restart_stream(self) -> list[str]:
        self._refuse_unsafe_quality()
        if (self.get("/livestreams/0") or {}).get("status") in ("Streaming", "Connecting", "Interrupted"):
            self.put("/livestreams/0/stop")
            time.sleep(0.8)
        self.put("/livestreams/0/start")
        return ["stream restarted"]

    def stop_stream(self) -> bool:
        if (self.get("/livestreams/0") or {}).get("status") == "Streaming":
            self.put("/livestreams/0/stop")
            return True
        return False


def _probe_tracker_phone(phone: TrackerPhone, fast_tcp_check: bool = True) -> TrackerPhone | None:
    if fast_tcp_check and not _tcp_port_open(phone._host, phone._port, timeout=TCP_PROBE_TIMEOUT_S):
        phone.close()
        return None
    try:
        phone.get("/system/product")
        phone.set_normal_timeouts()
        return phone
    except TrackerPhoneError:
        phone.close()
        return None


def find_tracker_phone(
    *,
    prefer: str = "usb",
    allow_usb: bool = True,
    explicit_host: str | None = None,
    remembered_base: str | None = None,
    remembered_name: str = "",
    remembered_via: str = "wifi",
    excluded_hosts: set[str] | None = None,
    bonjour_seconds: float = 4.5,
    deep_subnet_scan: bool = False,
    observe=None,
) -> TrackerPhone | None:
    """Fast multi-layer Blackmagic Camera discovery:
    1. Explicit/manual iPhone IP
    2. USB Personal Hotspot (172.20.10.1:4444) when allowed & cable link is up (<150ms)
    3. Last-remembered iPhone address (<100ms instant reconnect)
    4. Parallel LAN ARP neighbor TCP :4444 probe (<0.4s)
    5. Streaming early-exit Bonjour `_http._tcp` browse with macOS Local Network check
    6. Optional full /24 subnet port-4444 sweep on explicit Connect click
    7. USB fallback if Wi-Fi was preferred
    """
    tried_bases: set[str] = set()
    excluded = set(excluded_hosts or ())

    def report(stage: str) -> None:
        if observe:
            observe(stage)

    def try_candidate(base: str, name: str, via: str, fast_tcp: bool = True, allow_excluded: bool = False) -> TrackerPhone | None:
        norm = base.rstrip("/")
        if norm in tried_bases:
            return None
        host = _extract_host_from_url(norm) or ""
        if host and host in excluded and not allow_excluded:
            return None
        tried_bases.add(norm)
        probe = TrackerPhone(norm, name, via=via, timeout=PROBE_TIMEOUT_S, retries=1)
        return _probe_tracker_phone(probe, fast_tcp_check=fast_tcp)

    # 1. Explicit / manual iPhone IP override
    if explicit_host:
        report("explicit")
        for base, via in normalize_phone_candidates(explicit_host):
            found = try_candidate(base, f"iPhone ({explicit_host})", via=via, allow_excluded=True)
            if found:
                report("found")
                return found

    # 2. Fast USB Personal Hotspot probe when allowed & preferred
    has_usb = allow_usb and bool(usb_address())
    if prefer == "usb" and has_usb:
        report("usb")
        for scheme in ("https", "http"):
            found = try_candidate(f"{scheme}://{USB_PHONE_HOST}:4444", "iPhone (USB)", via="usb")
            if found:
                report("found")
                return found

    # 3. Last remembered iPhone address
    if remembered_base:
        report("remembered")
        found = try_candidate(remembered_base, remembered_name or "iPhone", via=remembered_via)
        if found:
            report("found")
            return found

    # 4. Fast parallel LAN ARP port-4444 sweep
    report("lan-scan")
    for ip in discover_lan_port4444(exclude=excluded):
        for scheme in ("https", "http"):
            found = try_candidate(f"{scheme}://{ip}:4444", f"iPhone ({ip})", via="wifi", fast_tcp=False)
            if found:
                report("found")
                return found

    # 5. Streaming Bonjour discovery
    bonjour_candidates: list[dict[str, str]] = []
    if bonjour_seconds > 0:
        report("bonjour")
        bonjour_candidates = discover_bonjour_phones(seconds=bonjour_seconds)
        for disc in bonjour_candidates:
            found = try_candidate(disc["base"], disc["model"] or disc["host"], via="wifi", fast_tcp=False)
            if found:
                report("found")
                return found

    # 6. Full /24 LAN subnet sweep on explicit Connect click
    if deep_subnet_scan:
        report("subnet-scan")
        already_hosts = {(_extract_host_from_url(b) or "") for b in tried_bases} | excluded
        for ip in discover_subnet_port4444(exclude=already_hosts):
            for scheme in ("https", "http"):
                found = try_candidate(f"{scheme}://{ip}:4444", f"iPhone ({ip})", via="wifi", fast_tcp=False)
                if found:
                    report("found")
                    return found

    # 7. USB fallback if Wi-Fi was preferred
    if prefer != "usb" and has_usb:
        report("usb")
        for scheme in ("https", "http"):
            found = try_candidate(f"{scheme}://{USB_PHONE_HOST}:4444", "iPhone (USB)", via="usb")
            if found:
                report("found")
                return found

    if bonjour_candidates:
        report("control-unavailable")
        raise TrackerDiscoveryError(
            "Blackmagic Camera was found on Bonjour, but its HTTP control server did not answer. "
            "Check macOS Local Network access, keep HTTP Server ON and Remote Camera Control OFF, then Reconnect."
        )

    report("idle")
    return None


# ---------------------------------------------------------------------------
# Isolated Zero-Queue SRT Ingest + On-Demand Phone Link Controller
# ---------------------------------------------------------------------------


class TrackerBlackmagicIngest:
    """Isolated newest-frame SRT -> JPEG ring buffer + on-demand Blackmagic REST controller."""

    FAST_RECONNECT_S = 1.0
    POLL_S = 2.0
    LIVE_POLL_S = 8.0
    DISCOVER_S = 4.0
    RESTART_GAP_S = 12.0
    STREAM_GRACE_S = 20.0
    RECOVER_GAP_S = 60.0
    CABLE_RETRY_S = 60.0
    STALL_TIMEOUT_S = 6.0
    ACTIVE_LEASE_S = 40.0

    def __init__(
        self,
        srt_port: int = 9720,
        settings_port: int = 8772,
        size: str = "1280x720",
        jpeg_quality: int = 4,
        phone_state_path: Path | None = None,
        explicit_phone_host: str | None = None,
        allow_usb: bool = True,
        excluded_hosts: set[str] | None = None,
    ) -> None:
        self.srt_port = srt_port
        self.settings_port = settings_port
        self.active_settings_port: int | None = settings_port
        self.settings_server_ok = False
        self.size = size
        self.jpeg_quality = max(2, min(12, jpeg_quality))
        self.phone_state_path = phone_state_path
        self.allow_usb = allow_usb
        self.excluded_hosts = {h.strip() for h in (excluded_hosts or set()) if h and h.strip()}

        self.boot_id = uuid.uuid4().hex[:10]
        self.stop_event = threading.Event()
        self.condition = threading.Condition()
        self.lifecycle = threading.RLock()

        self.latest_frame: bytes | None = None
        self.latest_seq = 0
        self.capture_frames = 0
        self.latest_at = 0.0
        self.readers = 0
        self.state = "waiting"
        self.last_error: str | None = None
        self.fps = 0.0
        self._fps_count = 0
        self._fps_since = time.monotonic()
        self.frame_times: deque[float] = deque(maxlen=600)
        self.stderr_tail: deque[str] = deque(maxlen=30)

        self._ffmpeg_bin: str | None = None
        self._ffmpeg_proc: subprocess.Popen[bytes] | None = None
        self._ffmpeg_started_at = 0.0
        self._srt_enabled = False
        self._settings_server: ThreadingHTTPServer | None = None

        # Cached network addresses
        self._addr_cache: dict[str, str | None] = {"wifi": None, "usb": None}
        self._addr_cached_at = 0.0
        self._addr_lock = threading.Lock()

        # Persisted phone memory
        persisted = self._load_persisted_state()
        saved_explicit = persisted.get("explicitHost")
        self.explicit_phone_host: str | None = (
            explicit_phone_host.strip()
            if isinstance(explicit_phone_host, str) and explicit_phone_host.strip()
            else (str(saved_explicit).strip() if isinstance(saved_explicit, str) and saved_explicit.strip() else None)
        )
        saved_base = persisted.get("lastBase")
        legacy_host = persisted.get("host")
        if isinstance(saved_base, str) and saved_base.strip():
            self.remembered_base: str | None = saved_base.strip()
        elif isinstance(legacy_host, str) and legacy_host.strip():
            cands = normalize_phone_candidates(legacy_host.strip())
            self.remembered_base = cands[0][0] if cands else None
        else:
            self.remembered_base = None
        self.remembered_host: str | None = _extract_host_from_url(self.remembered_base) or (
            str(legacy_host).strip() if isinstance(legacy_host, str) and legacy_host.strip() else None
        )
        self.remembered_name: str = str(persisted.get("lastName") or "")
        self.remembered_via: str = str(persisted.get("lastVia") or "wifi")

        # On-demand phone link state (stays passive until Blackmagic mode is active!)
        self.phone_lock = threading.RLock()
        self.phone: TrackerPhone | None = None
        self.phone_state: dict[str, object] = {"reachable": False}
        self.phone_error = ""
        self.discovery_issue = ""
        self.discovery_stage = "idle"
        self.needs_settings = False
        self.link_via: str | None = None
        self.retarget = False
        self.cable_without_server: tuple[str | None, float] | None = None
        self.streaming_since: float | None = None
        self.last_listener_restart = float("-inf")
        self.explicitly_active = False
        self.active_until = 0.0
        self.watching_until = 0.0
        self.last_discover = 0.0
        self.discover_attempts = 0
        self.last_poll = 0.0
        self.last_stream_try = 0.0
        self.wake_phone = threading.Event()
        self._state_listeners: list[Callable[[], None]] = []
        self._state_listeners_lock = threading.Lock()
        self._last_state_notify_at = 0.0
        self._was_live_notified = False

        # Backward-compatible live phone snapshot dict
        self.phone_info: dict[str, object] = self.phone_snapshot()

    def add_state_listener(self, cb: Callable[[], None]) -> None:
        with self._state_listeners_lock:
            if cb not in self._state_listeners:
                self._state_listeners.append(cb)

    def remove_state_listener(self, cb: Callable[[], None]) -> None:
        with self._state_listeners_lock:
            if cb in self._state_listeners:
                self._state_listeners.remove(cb)

    def _notify_state_change(self, *, force: bool = False) -> None:
        now = time.monotonic()
        with self._state_listeners_lock:
            if not self._state_listeners:
                return
            if not force and (now - self._last_state_notify_at) < 1.5:
                return
            self._last_state_notify_at = now
            listeners = list(self._state_listeners)
        for cb in listeners:
            try:
                cb()
            except Exception:
                pass

    def _load_persisted_state(self) -> dict[str, object]:
        if not self.phone_state_path or not self.phone_state_path.is_file():
            return {}
        try:
            data = json.loads(self.phone_state_path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def _persist_phone_memory(self, phone: TrackerPhone | None = None) -> None:
        if phone is not None:
            self.remembered_base = phone.base
            self.remembered_host = _extract_host_from_url(phone.base)
            self.remembered_name = phone.name
            self.remembered_via = phone.via
        if not self.phone_state_path:
            return
        try:
            self.phone_state_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.phone_state_path.with_suffix(".json.tmp")
            tmp.write_text(
                json.dumps(
                    {
                        "host": self.explicit_phone_host or self.remembered_host,
                        "explicitHost": self.explicit_phone_host,
                        "lastBase": self.remembered_base,
                        "lastHost": self.remembered_host,
                        "lastName": self.remembered_name,
                        "lastVia": self.remembered_via,
                        "updatedAt": time.time(),
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )
            tmp.replace(self.phone_state_path)
        except OSError:
            pass

    def addresses(self, force_refresh: bool = False) -> dict[str, str | None]:
        now = time.monotonic()
        with self._addr_lock:
            if not force_refresh and (now - self._addr_cached_at) < 3.0 and self._addr_cached_at > 0:
                return dict(self._addr_cache)
        wifi = lan_address()
        usb = usb_address() if self.allow_usb else None
        fresh = {
            "wifi": f"srt://{wifi}:{self.srt_port}" if wifi else None,
            "usb": f"srt://{usb}:{self.srt_port}" if usb else None,
        }
        with self._addr_lock:
            self._addr_cache = fresh
            self._addr_cached_at = now
        return dict(fresh)

    def settings_filename(self) -> str:
        addrs = self.addresses()
        host = _extract_host_from_url(addrs.get("wifi")) or _extract_host_from_url(addrs.get("usb"))
        if host:
            octets = [part for part in host.split(".") if part.isdigit()]
            if len(octets) == 4:
                return f"00-Tracker-{octets[2]}-{octets[3]}.xml"
        return SETTINGS_FILENAME

    def settings_xml(self) -> str:
        return build_tracker_platform_xml(self.addresses(force_refresh=True), self.srt_port)

    def settings_url(self) -> str | None:
        if self._srt_enabled and (not self.settings_server_ok or not self.active_settings_port):
            return None
        port = self.active_settings_port or self.settings_port
        addrs = self.addresses()
        host = _extract_host_from_url(addrs.get("wifi")) or _extract_host_from_url(addrs.get("usb"))
        if not host:
            return None
        return f"http://{host}:{port}/{self.settings_filename()}"

    def is_control_active(self) -> bool:
        now = time.monotonic()
        return self.explicitly_active or now < self.active_until or self.readers > 0

    def touch_active(self, lease_s: float | None = None) -> None:
        self.active_until = max(self.active_until, time.monotonic() + (lease_s or self.ACTIVE_LEASE_S))
        self.watching_until = max(self.watching_until, time.monotonic() + 20.0)
        self.wake_phone.set()

    def set_active(self, active: bool) -> dict[str, object]:
        if active:
            self.explicitly_active = True
            self.touch_active()
            if self._srt_enabled and (self._ffmpeg_proc is None or self._ffmpeg_proc.poll() is not None):
                self.launch_ffmpeg()
        else:
            self.explicitly_active = False
            self.active_until = 0.0
            self.watching_until = 0.0
            with self.phone_lock:
                if self.phone is not None:
                    self.phone.close()
                    self.phone = None
                self.phone_state = {"reachable": False}
                self.discovery_stage = "idle"
                self.streaming_since = None
                self.phone_info = self.phone_snapshot()
        self._notify_state_change(force=True)
        return {"ok": True, "active": self.is_control_active(), "doctor": self.doctor()}

    def _set_discovery_stage(self, stage: str) -> None:
        prev = self.discovery_stage
        self.discovery_stage = stage
        if stage != prev:
            self._notify_state_change(force=True)

    def _choose_link(self, addrs: dict[str, str | None], now: float) -> str:
        preferred = "usb" if (self.allow_usb and addrs.get("usb")) else "wifi"
        missing = self.cable_without_server
        if (
            preferred == "usb"
            and missing is not None
            and missing[0] == addrs.get("usb")
            and (now - missing[1]) < self.CABLE_RETRY_S
            and addrs.get("wifi")
        ):
            return "wifi"
        return preferred

    def push_jpeg_frame(self, jpeg_bytes: bytes, *, from_srt: bool = False) -> None:
        now = time.monotonic()
        with self.condition:
            self.latest_frame = jpeg_bytes
            self.latest_seq += 1
            if from_srt:
                self.capture_frames += 1
            self.latest_at = now
            self.state = "live"
            if from_srt:
                self.last_error = None
            self.frame_times.append(now)
            self._fps_count += 1
            elapsed = now - self._fps_since
            if elapsed >= 0.8:
                self.fps = round(self._fps_count / elapsed, 1)
                self._fps_count = 0
                self._fps_since = now
            became_live = not self._was_live_notified
            self._was_live_notified = True
            self.condition.notify_all()
        if became_live or self.is_control_active():
            self._notify_state_change(force=became_live)

    def wait_for_frame(self, last_seen: int, timeout: float = 1.5) -> tuple[int, bytes | None, float]:
        deadline = time.monotonic() + timeout
        with self.condition:
            while self.latest_seq <= last_seen and not self.stop_event.is_set():
                rem = deadline - time.monotonic()
                if rem <= 0:
                    return last_seen, None, 0.0
                self.condition.wait(timeout=rem)
            if self.latest_seq > last_seen and self.latest_frame is not None:
                return self.latest_seq, self.latest_frame, self.latest_at
            return last_seen, None, 0.0

    def get_latest_frame(self) -> tuple[int, bytes | None, float]:
        with self.condition:
            return self.latest_seq, self.latest_frame, self.latest_at

    def is_live(self) -> bool:
        with self.condition:
            return self.latest_frame is not None and (time.monotonic() - self.latest_at) < 4.5

    def frames_flowing(self) -> bool:
        with self.condition:
            return (
                self.capture_frames > 0
                and self.latest_frame is not None
                and (time.monotonic() - self.latest_at) < 4.5
            )

    # ------------------------------------------------------------------
    # Settings XML HTTP Server (:8772)
    # ------------------------------------------------------------------
    def _start_settings_http(self) -> None:
        ingest = self

        class XmlHandler(BaseHTTPRequestHandler):
            disable_nagle_algorithm = True

            def log_message(self, _fmt: str, *_args) -> None:
                return

            def do_GET(self) -> None:
                parsed = urllib.parse.urlsplit(self.path)
                p = parsed.path
                if p == "/tracker.xml" or (p.startswith("/00-Tracker") and p.endswith(".xml")):
                    payload = ingest.settings_xml().encode("utf-8")
                    fname = ingest.settings_filename()
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "application/xml; charset=utf-8")
                    self.send_header("Content-Disposition", f'attachment; filename="{fname}"')
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                    return
                self.send_response(HTTPStatus.NOT_FOUND)
                self.end_headers()

        class _ReusableXmlServer(ThreadingHTTPServer):
            allow_reuse_address = True
            daemon_threads = True

        for offset in range(4):
            port = self.settings_port + offset
            try:
                srv = _ReusableXmlServer(("0.0.0.0", port), XmlHandler)
                self._settings_server = srv
                self.active_settings_port = port
                self.settings_server_ok = True
                threading.Thread(
                    target=srv.serve_forever,
                    kwargs={"poll_interval": 0.1},
                    daemon=True,
                    name="tracker-xml-http",
                ).start()
                return
            except OSError:
                continue
        self._settings_server = None
        self.settings_server_ok = False

    # ------------------------------------------------------------------
    # Ultra-Low-Latency FFmpeg SRT -> MJPEG Receiver & Watchdog
    # ------------------------------------------------------------------
    def _ffmpeg_cmd(self, ffmpeg_bin: str) -> list[str]:
        width, height = self.size.split("x")
        vf = f"scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2"
        srt_url = f"srt://0.0.0.0:{self.srt_port}?mode=listener&latency=20000"
        return [
            ffmpeg_bin,
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "warning",
            "-fflags",
            "nobuffer+discardcorrupt",
            "-flags",
            "low_delay",
            "-thread_type",
            "slice",
            "-probesize",
            "200000",
            "-analyzeduration",
            "400000",
            "-i",
            srt_url,
            "-an",
            "-vf",
            vf,
            "-sws_flags",
            "fast_bilinear",
            "-fps_mode",
            "passthrough",
            "-q:v",
            str(self.jpeg_quality),
            "-vcodec",
            "mjpeg",
            "-flush_packets",
            "1",
            "-f",
            "image2pipe",
            "pipe:1",
        ]

    def _stop_ffmpeg(self) -> None:
        with self.lifecycle:
            with self.condition:
                proc = self._ffmpeg_proc
                self._ffmpeg_proc = None
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=0.35)
            except subprocess.TimeoutExpired:
                proc.kill()
                try:
                    proc.wait(timeout=0.5)
                except subprocess.TimeoutExpired:
                    pass

    def launch_ffmpeg(self) -> bool:
        with self.lifecycle:
            self._stop_ffmpeg()
            ffmpeg_bin = find_srt_ffmpeg(force_refresh=(self._ffmpeg_bin is None))
            self._ffmpeg_bin = ffmpeg_bin
            if not ffmpeg_bin:
                with self.condition:
                    self.capture_frames = 0
                    self.state = "down"
                    self.last_error = (
                        "FFmpeg with SRT protocol support was not found. Install ffmpeg-full (`brew install ffmpeg-full`) or set SPATIAL_TRACKER_FFMPEG."
                    )
                return False
            with self.condition:
                self.capture_frames = 0
                self.state = "waiting"
                self.last_error = None
                self.stderr_tail.clear()
            try:
                proc = subprocess.Popen(
                    self._ffmpeg_cmd(ffmpeg_bin),
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    bufsize=0,
                )
            except OSError as exc:
                with self.condition:
                    self.state = "down"
                    self.last_error = f"FFmpeg could not start: {exc}"
                return False
            with self.condition:
                self._ffmpeg_proc = proc
                self._ffmpeg_started_at = time.monotonic()
            threading.Thread(target=self._read_mjpeg, args=(proc,), daemon=True, name="tracker-srt-read").start()
            threading.Thread(target=self._read_stderr, args=(proc,), daemon=True, name="tracker-srt-stderr").start()
            return True

    def _read_stderr(self, proc: subprocess.Popen[bytes]) -> None:
        assert proc.stderr is not None
        for raw in proc.stderr:
            line = raw.decode("utf-8", "replace").strip()
            if not line:
                continue
            with self.condition:
                if self._ffmpeg_proc is not proc:
                    return
                self.stderr_tail.append(line)
                if not self.frames_flowing():
                    self.last_error = line

    def _read_mjpeg(self, proc: subprocess.Popen[bytes]) -> None:
        assert proc.stdout is not None
        # Unbuffered OS pipe read returns immediately as bytes arrive (eliminates 33-66ms BufferedReader batching).
        fd: int | None = None
        try:
            fd = proc.stdout.fileno()
        except (AttributeError, OSError, ValueError):
            fd = None
        buf = bytearray()
        while not self.stop_event.is_set():
            if fd is not None:
                try:
                    chunk = os.read(fd, 65536)
                except OSError:
                    break
            elif hasattr(proc.stdout, "read1"):
                chunk = proc.stdout.read1(65536)  # type: ignore[attr-defined]
            else:
                chunk = proc.stdout.read(65536)
            if not chunk:
                break
            buf.extend(chunk)
            while True:
                soi = buf.find(b"\xff\xd8")
                if soi < 0:
                    if len(buf) > 2:
                        del buf[:-2]
                    break
                if soi > 0:
                    del buf[:soi]
                eoi = buf.find(b"\xff\xd9", 2)
                if eoi < 0:
                    break
                frame = bytes(buf[: eoi + 2])
                del buf[: eoi + 2]
                with self.condition:
                    if self._ffmpeg_proc is not proc:
                        return
                self.push_jpeg_frame(frame, from_srt=True)

    def _watchdog_loop(self) -> None:
        while not self.stop_event.wait(1.5):
            if not self._srt_enabled:
                continue
            now = time.monotonic()
            with self.condition:
                proc = self._ffmpeg_proc
                dead = proc is None or proc.poll() is not None
                started_age = now - self._ffmpeg_started_at if self._ffmpeg_started_at > 0 else 999.0
                active_capture_frames = self.capture_frames
                frame_gap = (now - self.latest_at) if self.latest_at > 0 else 0.0
                dropped_live = self._was_live_notified and (
                    self.latest_frame is None or (now - self.latest_at) >= 4.5
                )
                if dropped_live:
                    self._was_live_notified = False
            if dropped_live:
                self._notify_state_change(force=True)
            if dead:
                if self._ffmpeg_bin is None and started_age < 10.0:
                    continue
                if active_capture_frames == 0 and started_age < 3.0:
                    continue
                if not self.stop_event.is_set():
                    self.launch_ffmpeg()
                continue
            if active_capture_frames > 0 and frame_gap > self.STALL_TIMEOUT_S:
                if not self.stop_event.is_set():
                    self.launch_ffmpeg()

    # ------------------------------------------------------------------
    # On-Demand Phone Link Loop & Public Control Methods
    # ------------------------------------------------------------------
    @staticmethod
    def _fast_probe_known_phone(
        addrs: dict[str, str | None],
        allow_usb: bool,
        explicit_host: str | None,
        remembered_base: str | None,
        remembered_name: str,
        remembered_via: str,
        excluded_hosts: set[str],
    ) -> TrackerPhone | None:
        candidates: list[tuple[str, str, str, bool]] = []
        if explicit_host:
            for base, via in normalize_phone_candidates(explicit_host):
                candidates.append((base, f"iPhone ({explicit_host})", via, True))
        if allow_usb and addrs.get("usb"):
            candidates.append((f"https://{USB_PHONE_HOST}:4444", "iPhone (USB)", "usb", False))
        if remembered_base:
            candidates.append((remembered_base, remembered_name or "iPhone", remembered_via or "wifi", False))
        seen: set[str] = set()
        for base, name, via, allow_excl in candidates:
            norm = base.rstrip("/")
            if norm in seen:
                continue
            host = _extract_host_from_url(norm) or ""
            if host and host in excluded_hosts and not allow_excl:
                continue
            seen.add(norm)
            probe = TrackerPhone(norm, name, via=via, timeout=PROBE_TIMEOUT_S, retries=1)
            found = _probe_tracker_phone(probe, fast_tcp_check=True)
            if found is not None:
                return found
        return None

    def _phone_loop(self) -> None:
        while not self.stop_event.is_set():
            if self.is_control_active():
                try:
                    self._phone_tick()
                except Exception as exc:
                    self.phone_error = str(exc)
                    self.phone_info = self.phone_snapshot()
                wait_s = self.FAST_RECONNECT_S if (self.phone is None and not self.frames_flowing()) else self.POLL_S
            else:
                wait_s = 1.5
            self.wake_phone.wait(wait_s)
            self.wake_phone.clear()

    def _phone_tick(self) -> None:
        now = time.monotonic()
        addrs = self.addresses()
        live = self.frames_flowing()
        watching = now < self.watching_until
        interval = self.LIVE_POLL_S if (live and not watching) else self.POLL_S

        if live:
            self.streaming_since = None
            self.needs_settings = False
            self.phone_error = ""
            self.discovery_issue = ""

        need_discover = False
        need_fast_probe = False
        explicit_host: str | None = None
        rem_base: str | None = None
        rem_name = ""
        rem_via = "wifi"
        bonjour_wait = 4.5
        with self.phone_lock:
            if self.phone is None:
                explicit_host = self.explicit_phone_host
                rem_base = self.remembered_base
                rem_name = self.remembered_name
                rem_via = self.remembered_via
                if now - self.last_discover >= self.DISCOVER_S or self.last_discover == 0.0:
                    self.last_discover = now
                    self.discover_attempts += 1
                    need_discover = True
                    bonjour_wait = 5.5 if self.discover_attempts == 1 else 3.5
                elif explicit_host or rem_base or (self.allow_usb and addrs.get("usb")):
                    need_fast_probe = True

        if need_fast_probe:
            fast_found = self._fast_probe_known_phone(
                addrs,
                self.allow_usb,
                explicit_host,
                rem_base,
                rem_name,
                rem_via,
                self.excluded_hosts,
            )
            if fast_found is not None:
                with self.phone_lock:
                    if self.phone is None:
                        self.phone = fast_found
                        self.discovery_issue = ""
                        self.phone_error = ""
                        self.last_stream_try = 0.0
                        self._persist_phone_memory(fast_found)

        if need_discover:
            try:
                discovered = find_tracker_phone(
                    prefer="usb" if (self.allow_usb and addrs.get("usb")) else "wifi",
                    allow_usb=self.allow_usb,
                    explicit_host=explicit_host,
                    remembered_base=rem_base,
                    remembered_name=rem_name,
                    remembered_via=rem_via,
                    excluded_hosts=self.excluded_hosts,
                    bonjour_seconds=bonjour_wait,
                    deep_subnet_scan=(self.discover_attempts == 1 or self.discover_attempts % 5 == 0),
                    observe=self._set_discovery_stage,
                )
                with self.phone_lock:
                    self.discovery_issue = ""
                    if self.phone is None and discovered is not None:
                        self.phone = discovered
                        self.phone_error = ""
                        self.last_stream_try = 0.0
                        self._persist_phone_memory(discovered)
            except TrackerDiscoveryError as exc:
                with self.phone_lock:
                    self.discovery_issue = str(exc)
                    self.phone_error = str(exc)
                    self.phone_state = {"reachable": False}
                    self.phone_info = self.phone_snapshot()
                return

        listener_recover_due = False
        with self.phone_lock:
            if self.phone is None:
                self.phone_state = {"reachable": False}
                self.phone_info = self.phone_snapshot()
                return
            if now - self.last_poll >= interval or not live:
                self.last_poll = now
                st = self.phone.status(
                    full=watching or not self.phone_state.get("reachable"),
                    previous=self.phone_state,
                )
                if not st.get("reachable"):
                    self.phone.close()
                    self.phone = None
                    self.phone_state = {"reachable": False}
                    self.streaming_since = None
                    self.last_stream_try = 0.0
                    self.phone_info = self.phone_snapshot()
                    return
                self.phone_state = st

            active_link = self._choose_link(addrs, now)
            if self.link_via is not None and active_link != self.link_via:
                self.retarget = True
                self.streaming_since = None
            self.link_via = active_link

            if live and not self.retarget:
                self.phone_info = self.phone_snapshot()
                return

            if self.retarget or (not live and (now - self.last_stream_try >= self.RESTART_GAP_S or self.last_stream_try == 0.0)):
                self.retarget = False
                self.last_stream_try = now
                listener_recover_due = self._aim_locked(active_link, addrs, now)
            self.phone_info = self.phone_snapshot()

        if listener_recover_due and not self.stop_event.is_set():
            self.launch_ffmpeg()
            time.sleep(0.25)
            with self.phone_lock:
                if self.phone is not None:
                    try:
                        self.phone.restart_stream()
                        self.phone_error = ""
                    except TrackerPhoneError as exc:
                        self.phone_error = str(exc)
                self.phone_info = self.phone_snapshot()

    def _aim_locked(self, link: str, addrs: dict[str, str | None], now: float) -> bool:
        assert self.phone is not None
        try:
            steps = self.phone.stream_to(link, addrs, force_restart=False)
            self.needs_settings = False
            self.phone_error = ""
            if steps:
                self.streaming_since = now
            elif self.streaming_since is None:
                self.streaming_since = now
            elif (
                (now - self.streaming_since) >= self.STREAM_GRACE_S
                and (now - self.last_listener_restart) >= self.RECOVER_GAP_S
            ):
                self.last_listener_restart = now
                self.streaming_since = now
                return True
            return False
        except TrackerNeedsSettings as exc:
            if link == "usb" and addrs.get("wifi"):
                self.cable_without_server = (addrs.get("usb"), now)
                self.link_via = "wifi"
                return self._aim_locked("wifi", addrs, now)
            self.needs_settings = True
            self.phone_error = str(exc)
            return False
        except TrackerPhoneError as exc:
            self.phone_error = str(exc)
            return False

    def set_phone_host(self, host: str | None) -> dict[str, object]:
        clean = host.strip() if host else None
        self.touch_active()
        with self.phone_lock:
            self.explicit_phone_host = clean
            if self.phone is not None:
                self.phone.close()
                self.phone = None
            self.last_discover = 0.0
            self.last_stream_try = 0.0
            self.streaming_since = None
            self.phone_error = ""
            self.discovery_issue = ""
            self._persist_phone_memory()
        addrs = self.addresses(force_refresh=True)
        if clean:
            found = find_tracker_phone(
                prefer="usb" if self.allow_usb else "wifi",
                allow_usb=self.allow_usb,
                explicit_host=clean,
                excluded_hosts=self.excluded_hosts,
                bonjour_seconds=0.0,
                observe=self._set_discovery_stage,
            )
            with self.phone_lock:
                if found:
                    self.phone = found
                    self.phone_state = found.status(full=True)
                    self.phone_error = ""
                    self.discovery_issue = ""
                    self._persist_phone_memory(found)
                    if not self.frames_flowing():
                        link = self._choose_link(addrs, time.monotonic())
                        self.link_via = link
                        self.last_stream_try = time.monotonic()
                        self._aim_locked(link, addrs, time.monotonic())
                        self.phone_state = found.status(full=True, previous=self.phone_state)
                else:
                    self.phone_state = {"reachable": False}
                    self.phone_error = (
                        f"Could not reach Blackmagic Camera at {clean} — confirm HTTP Server is ON and Remote Camera Control is OFF."
                    )
                self.phone_info = self.phone_snapshot()
        else:
            with self.phone_lock:
                self.phone_info = self.phone_snapshot()
        self.wake_phone.set()
        return self.phone_snapshot()

    def probe_phone(self, host: str | None = None) -> dict[str, object]:
        target = (host or self.explicit_phone_host or self.remembered_host or "").strip()
        if not target and self.allow_usb:
            target = USB_PHONE_HOST
        if not target:
            with self.phone_lock:
                self.phone_state = {"reachable": False}
                self.phone_error = "No tracker phone pinned yet."
                self.phone_info = self.phone_snapshot()
                return dict(self.phone_info)
        if target in self.excluded_hosts and target != self.explicit_phone_host:
            with self.phone_lock:
                self.phone_state = {"reachable": False}
                self.phone_error = f"Skipped excluded host {target} (reserved by another camera bridge)."
                self.phone_info = self.phone_snapshot()
                return dict(self.phone_info)

        for base, via in normalize_phone_candidates(target):
            probe = TrackerPhone(base, f"Blackmagic ({target})", via=via, timeout=PROBE_TIMEOUT_S, retries=1)
            found = _probe_tracker_phone(probe, fast_tcp_check=True)
            if found is not None:
                st = found.status(full=True)
                found.close()
                with self.phone_lock:
                    self.phone_state = st
                    self.phone_error = ""
                    self.phone_info = self.phone_snapshot()
                    return dict(self.phone_info)

        with self.phone_lock:
            self.phone_state = {"reachable": False}
            self.phone_error = f"Could not reach Blackmagic Camera at {target}."
            self.phone_info = self.phone_snapshot()
            return dict(self.phone_info)

    def discover_now(self) -> dict[str, object]:
        """One-click deep discovery + immediate SRT stream start."""
        self.explicitly_active = True
        self.touch_active()
        if self._srt_enabled and (self._ffmpeg_proc is None or self._ffmpeg_proc.poll() is not None):
            self.launch_ffmpeg()
        addrs = self.addresses(force_refresh=True)
        now = time.monotonic()
        with self.phone_lock:
            explicit_host = self.explicit_phone_host
            rem_base = self.remembered_base
            rem_name = self.remembered_name
            rem_via = self.remembered_via
            already = self.phone
            self.last_discover = now
            self.last_stream_try = 0.0
            self.discovery_issue = ""
            self.cable_without_server = None
        if already is None:
            try:
                found = find_tracker_phone(
                    prefer="usb" if (self.allow_usb and addrs.get("usb")) else "wifi",
                    allow_usb=self.allow_usb,
                    explicit_host=explicit_host,
                    remembered_base=rem_base,
                    remembered_name=rem_name,
                    remembered_via=rem_via,
                    excluded_hosts=self.excluded_hosts,
                    bonjour_seconds=3.5,
                    deep_subnet_scan=True,
                    observe=self._set_discovery_stage,
                )
            except TrackerDiscoveryError as exc:
                with self.phone_lock:
                    self.discovery_issue = str(exc)
                    self.phone_error = str(exc)
                    self.phone_state = {"reachable": False}
                    self.phone_info = self.phone_snapshot()
                return {"ok": False, "phone": self.phone_snapshot(), "doctor": self.doctor()}
            if found is not None:
                with self.phone_lock:
                    if self.phone is None:
                        self.phone = found
                        self.phone_state = found.status(full=True)
                        self.phone_error = ""
                        self.discovery_issue = ""
                        self._persist_phone_memory(found)
        if not self.frames_flowing():
            with self.phone_lock:
                if self.phone is not None:
                    link = self._choose_link(addrs, time.monotonic())
                    self.link_via = link
                    self.last_stream_try = time.monotonic()
                    self._aim_locked(link, addrs, time.monotonic())
                    self.phone_state = self.phone.status(full=True, previous=self.phone_state)
                self.phone_info = self.phone_snapshot()
        self.wake_phone.set()
        snap = self.phone_snapshot()
        return {"ok": bool(snap.get("reachable")), "phone": snap, "doctor": self.doctor()}

    def discover_phone(self) -> dict[str, object]:
        return self.discover_now().get("phone", self.phone_snapshot())  # type: ignore[return-value]

    def restart(self, reset_phone_stream: bool = False) -> dict[str, object]:
        self.explicitly_active = True
        self.touch_active()
        addrs = self.addresses(force_refresh=True)
        if self._srt_enabled:
            self.launch_ffmpeg()
        with self.phone_lock:
            self.last_discover = 0.0
            self.last_stream_try = 0.0
            self.streaming_since = None
            self.cable_without_server = None
            self.discovery_issue = ""
            explicit_host = self.explicit_phone_host
            rem_base = self.remembered_base
            rem_name = self.remembered_name
            rem_via = self.remembered_via
            has_phone = self.phone is not None
        if reset_phone_stream:
            if not has_phone:
                try:
                    found = find_tracker_phone(
                        prefer="usb" if (self.allow_usb and addrs.get("usb")) else "wifi",
                        allow_usb=self.allow_usb,
                        explicit_host=explicit_host,
                        remembered_base=rem_base,
                        remembered_name=rem_name,
                        remembered_via=rem_via,
                        excluded_hosts=self.excluded_hosts,
                        bonjour_seconds=3.5,
                        observe=self._set_discovery_stage,
                    )
                    if found is not None:
                        with self.phone_lock:
                            if self.phone is None:
                                self.phone = found
                                self.phone_state = found.status(full=True)
                                self._persist_phone_memory(found)
                except TrackerDiscoveryError as exc:
                    with self.phone_lock:
                        self.discovery_issue = str(exc)
                        self.phone_error = str(exc)
            with self.phone_lock:
                if self.phone:
                    try:
                        link = self._choose_link(addrs, time.monotonic())
                        self.phone.stream_to(link, addrs, force_restart=True)
                        self.streaming_since = time.monotonic()
                        self.needs_settings = False
                        self.phone_error = ""
                    except TrackerNeedsSettings as exc:
                        self.needs_settings = True
                        self.phone_error = str(exc)
                    except TrackerPhoneError as exc:
                        self.phone_error = str(exc)
                self.phone_info = self.phone_snapshot()
        self.wake_phone.set()
        return {"ok": True, "restarted": True, "doctor": self.doctor()}

    def phone_snapshot(self) -> dict[str, object]:
        state_ref = self.phone_state
        return {
            **state_ref,
            "reachable": bool(state_ref.get("reachable")),
            "error": self.phone_error or None,
            "discoveryIssue": self.discovery_issue or None,
            "discoveryStage": self.discovery_stage,
            "needsSettings": self.needs_settings,
            "addresses": self.addresses(),
            "link": self.link_via,
            "explicitHost": self.explicit_phone_host,
            "rememberedHost": self.remembered_host,
            "excludedHost": sorted(self.excluded_hosts)[0] if self.excluded_hosts else None,
            "allowUsb": self.allow_usb,
        }

    def cadence(self) -> dict[str, object]:
        with self.condition:
            return cadence_summary(list(self.frame_times), time.monotonic())

    def ffmpeg_running(self) -> bool:
        with self.condition:
            return bool(self._ffmpeg_proc and self._ffmpeg_proc.poll() is None)

    def last_frame_age_seconds(self) -> float | None:
        with self.condition:
            if not self.latest_at:
                return None
            return round(time.monotonic() - self.latest_at, 2)

    def doctor(self) -> dict[str, object]:
        phone = self.phone_snapshot()
        addrs = phone.get("addresses") if isinstance(phone.get("addresses"), dict) else {}
        wifi_ip = _extract_host_from_url(addrs.get("wifi"))
        usb_ip = _extract_host_from_url(addrs.get("usb"))
        live = self.is_live()
        ff_running = self.ffmpeg_running()
        ff_available = self._ffmpeg_bin is not None or find_srt_ffmpeg() is not None
        reachable = bool(phone.get("reachable"))
        needs_settings = bool(phone.get("needsSettings"))
        discovery_issue = str(phone.get("discoveryIssue") or "")
        phone_err = str(phone.get("error") or "")
        stream_status = phone.get("streamStatus")
        quality = phone.get("quality")
        unsafe_quality = bool(quality and quality in UNSAFE_QUALITIES)
        via = "USB cable" if phone.get("via") == "usb" else "Wi-Fi"
        cad = self.cadence()
        active = self.is_control_active()

        steps: list[str] = []
        mode = "live"
        if live:
            headline = f"Blackmagic live over {via}" if reachable else "Blackmagic SRT stream live"
        elif self._srt_enabled and not ff_available:
            mode = "problem"
            headline = "FFmpeg with SRT support not found"
            steps = [
                "Install SRT-capable FFmpeg via Homebrew: `brew install ffmpeg-full`.",
                "Or set `SPATIAL_TRACKER_FFMPEG=/path/to/ffmpeg` and restart the local :8770 router.",
            ]
        elif needs_settings:
            mode = "problem"
            fname = self.settings_filename()
            headline = (
                f"Scan QR once to add Tracker SRT ({wifi_ip})"
                if wifi_ip
                else "Import Tracker SRT profile once on iPhone"
            )
            steps = [
                f"Scan the QR code with iPhone Camera → tap Download ({fname}).",
                f"In Blackmagic Camera: tap ⚙ Settings (bottom right) → Live Stream › Platform › Import Stream Settings → tap {fname} (top of Downloads).",
                "Return to the Camera tab — live video starts automatically.",
            ]
        elif discovery_issue and not reachable:
            mode = "problem"
            headline = "Allow Local Network access or enter iPhone IP"
            steps = [
                discovery_issue,
                "Fastest workaround: enter your iPhone Wi-Fi IP below (Settings › Wi-Fi › ⓘ) or plug in USB with Personal Hotspot.",
            ]
        elif not reachable:
            mode = "connect"
            headline = "Open Blackmagic Camera on iPhone"
            steps = [
                "Open the Blackmagic Camera app on iPhone (keep it on screen).",
                "Tap ⚙ Settings (bottom right inside Blackmagic, not iPhone Settings) → Network Access → turn HTTP Server ON.",
                "In that same Blackmagic Settings menu: turn Remote Camera Control OFF.",
                "Stay on the same Wi-Fi (or plug USB + Personal Hotspot) — auto-connects within seconds.",
            ]
        elif unsafe_quality:
            mode = "problem"
            headline = f"Change Quality from {quality} to Standard"
            steps = [
                f"Quality {quality!r} crashes Blackmagic Camera on stream start.",
                "In Blackmagic Camera: ⚙ Settings › Live Stream › Quality › select Standard.",
            ]
        elif phone_err:
            mode = "problem"
            headline = "Blackmagic connected — stream needs attention"
            steps = [
                phone_err,
                "Confirm ⚙ Settings › Remote Camera Control is OFF, then click Restart Video.",
            ]
        else:
            mode = "starting"
            headline = f"Connected to {phone.get('model') or 'iPhone'} — starting SRT video…"
            steps = [
                f"Streaming to {phone.get('server') or f'this Mac ({wifi_ip or usb_ip})'} on UDP :{self.srt_port}.",
                "Video usually appears within 1–3 seconds. If iPhone Mirroring is open on your Mac, close it so iOS releases the camera.",
            ]

        return {
            "ok": True,
            "source": "blackmagic",
            "active": active,
            "via": via if reachable else None,
            "live": live,
            "mode": mode,
            "headline": headline,
            "steps": steps,
            "macWifiIp": wifi_ip,
            "macUsbIp": usb_ip,
            "srtPort": self.srt_port,
            "ffmpegAvailable": ff_available,
            "ffmpegRunning": ff_running,
            "settingsUrl": self.settings_url(),
            "settingsFilename": self.settings_filename(),
            "settingsServerReady": self.settings_server_ok,
            "discoveryStage": self.discovery_stage,
            "discoveryIssue": discovery_issue or None,
            "rememberedHost": self.remembered_host,
            "explicitHost": self.explicit_phone_host,
            "needsSettings": needs_settings,
            "streamStatus": stream_status,
            "platform": phone.get("platform"),
            "server": phone.get("server"),
            "quality": quality,
            "cadence": cad,
            "phone": phone,
            "items": [
                {
                    "id": "ffmpeg",
                    "title": "SRT receiver (FFmpeg)",
                    "ok": ff_running if self._srt_enabled else ff_available,
                    "evidence": (
                        f"Listening on UDP :{self.srt_port}"
                        if ff_running
                        else (self.last_error or ("SRT FFmpeg ready" if ff_available else "FFmpeg with SRT not found"))
                    ),
                },
                {
                    "id": "phone",
                    "title": "Blackmagic HTTP API",
                    "ok": reachable,
                    "evidence": (
                        f"{phone.get('model') or 'iPhone'} · v{phone.get('app') or '?'} ({via})"
                        if reachable
                        else (discovery_issue or phone_err or "Waiting for HTTP Server ON + Remote Camera Control OFF")
                    ),
                },
                {
                    "id": "stream",
                    "title": "Live video frames",
                    "ok": True if live else (None if (reachable and not needs_settings and not unsafe_quality and not phone_err) else False),
                    "evidence": (
                        f"{cad['fps']} fps" + (f" · {round(float(cad['p95Ms']))}ms" if cad.get("p95Ms") is not None else "")
                        if live
                        else (
                            f"Starting ({stream_status or 'connecting'})"
                            if reachable and not needs_settings and not unsafe_quality
                            else "Waiting for stream"
                        )
                    ),
                },
            ],
        }

    def act(self, action: str, value: str | None = None) -> dict[str, object]:
        """Execute a proven safe Blackmagic Camera 3.5+ live control action."""
        valid_actions = {
            "autofocus",
            "focus-once",
            "exposure",
            "iso",
            "shutter",
            "white-balance",
            "lens",
            "stabilization",
            "auto",
            "lock-tracking",
            "start",
            "stop",
        }
        if not action or action not in valid_actions:
            raise ValueError(f"Unknown Blackmagic camera control {action!r}")
        if action in ("iso", "shutter", "white-balance", "lens") and value is None:
            raise ValueError(f"Blackmagic camera control {action!r} requires a numeric value")
        self.touch_active()
        addrs = self.addresses(force_refresh=action in ("start", "stop"))
        with self.phone_lock:
            existing = self.phone
            explicit_host = self.explicit_phone_host
            rem_base = self.remembered_base
            rem_name = self.remembered_name
            rem_via = self.remembered_via
        if existing is None:
            found = find_tracker_phone(
                prefer="usb" if (self.allow_usb and addrs.get("usb")) else "wifi",
                allow_usb=self.allow_usb,
                explicit_host=explicit_host,
                remembered_base=rem_base,
                remembered_name=rem_name,
                remembered_via=rem_via,
                excluded_hosts=self.excluded_hosts,
                bonjour_seconds=3.0,
                observe=self._set_discovery_stage,
            )
            if found is not None:
                with self.phone_lock:
                    if self.phone is None:
                        self.phone = found
                        self._persist_phone_memory(found)
        with self.phone_lock:
            if self.phone is None:
                raise TrackerPhoneError(
                    "Blackmagic Camera is not reachable — open it on iPhone with HTTP Server ON and Remote Camera Control OFF."
                )
            p = self.phone
            if action == "autofocus":
                p.set_autofocus(value in ("1", "true", "on"))
            elif action == "focus-once":
                p.focus_once()
            elif action == "exposure":
                p.set_auto_exposure(value in ("1", "true", "on"))
            elif action == "iso" and value is not None:
                p.set_iso(int(float(value)))
            elif action == "shutter" and value is not None:
                p.set_shutter(int(float(value)))
            elif action == "white-balance" and value is not None:
                p.set_white_balance(int(float(value)))
            elif action == "lens" and value is not None:
                p.set_lens(int(float(value)))
            elif action == "stabilization":
                p.set_stabilization(value in ("1", "true", "on"))
            elif action == "auto":
                p.set_auto_exposure(True)
                p.set_autofocus(True)
            elif action == "lock-tracking":
                p.set_autofocus(False)
                p.set_auto_exposure(False)
                p.set_stabilization(False)
                p.set_shutter(120)
                p.set_iso(1600)
                p.set_white_balance(5000)
            elif action == "start":
                link = self._choose_link(addrs, time.monotonic())
                p.stream_to(link, addrs, force_restart=True)
                self.streaming_since = time.monotonic()
                self.needs_settings = False
            elif action == "stop":
                p.stop_stream()
            else:
                raise ValueError(f"Unknown Blackmagic camera control {action!r}")
            self.phone_state = p.status(full=True)
            self.phone_error = ""
            self.phone_info = self.phone_snapshot()
            return self.phone_snapshot()

    def apply_projector_room_preset(
        self,
        *,
        shutter_denom: int = 120,
        iso: int = 1600,
        wb_kelvin: int = 5000,
        host: str | None = None,
    ) -> dict[str, object]:
        """Locks crisp manual shutter (1/120s), elevated ISO, and fixed WB on Blackmagic iPhone
        to prevent dark-room auto-exposure motion blur during full-body projector mocap."""
        target = (host or self.explicit_phone_host or self.remembered_host or "").strip()
        if not target and self.phone is not None:
            target = self.phone._host
        if not target and self.allow_usb and usb_address():
            target = USB_PHONE_HOST
        if not target:
            return {
                "ok": False,
                "applied": False,
                "error": "No Blackmagic iPhone connected yet. Connect Blackmagic or set iPhone IP first.",
                "preset": {"shutterDenom": shutter_denom, "iso": iso, "wbKelvin": wb_kelvin},
            }

        clamped_shutter = max(50, min(1000, int(shutter_denom)))
        clamped_iso = max(100, min(12800, int(iso)))
        clamped_wb = max(2500, min(8500, int(wb_kelvin)))
        steps = [
            ("autoExposure", "PUT", f"{API_PATH}/video/autoExposure", {"mode": "Off", "type": ""}),
            ("shutter", "PUT", f"{API_PATH}/video/shutter", {"shutterSpeed": clamped_shutter}),
            ("iso", "PUT", f"{API_PATH}/video/iso", {"iso": clamped_iso}),
            ("whiteBalance", "PUT", f"{API_PATH}/video/whiteBalance", {"whiteBalance": clamped_wb}),
        ]
        applied: list[str] = []
        errors: list[str] = []
        for name, method, endpoint, payload in steps:
            try:
                conn = http.client.HTTPSConnection(target, 4444, timeout=1.6, context=_ssl_context())
                conn.request(
                    method,
                    endpoint,
                    body=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                )
                resp = conn.getresponse()
                resp.read()
                conn.close()
                if resp.status < 400:
                    applied.append(name)
                else:
                    errors.append(f"{name}: HTTP {resp.status}")
            except Exception as exc:
                errors.append(f"{name}: {exc}")
                break

        return {
            "ok": len(applied) > 0,
            "applied": len(applied) > 0,
            "host": target,
            "appliedSteps": applied,
            "errors": errors,
            "preset": {
                "shutterDenom": clamped_shutter,
                "iso": clamped_iso,
                "wbKelvin": clamped_wb,
            },
        }

    def start(self, enable_srt: bool = True) -> None:
        self.stop_event.clear()
        self._srt_enabled = bool(enable_srt)
        if enable_srt:
            self._start_settings_http()
            self.launch_ffmpeg()
            threading.Thread(target=self._phone_loop, daemon=True, name="tracker-phone-link").start()
            threading.Thread(target=self._watchdog_loop, daemon=True, name="tracker-srt-watchdog").start()

    def stop(self) -> None:
        self.stop_event.set()
        self.wake_phone.set()
        self._stop_ffmpeg()
        with self.phone_lock:
            if self.phone is not None:
                self.phone.close()
                self.phone = None
        if self._settings_server is not None:
            srv = self._settings_server
            self._settings_server = None
            try:
                srv.shutdown()
            except Exception:
                pass
            try:
                srv.server_close()
            except Exception:
                pass
        with self.condition:
            self.condition.notify_all()

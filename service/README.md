# `service` — Standalone Real-Time Perception Router Service

Completely isolated, forkable Python + macOS Apple Vision ANE + ONNX CoreML EP / MLX real-time perception service.

- **Default Ports**: HTTP + SSE `:8770` · Blackmagic SRT UDP `:9720` · Settings XML `:8772` (`/00-Tracker-Mac.xml`)
- **Zero-Install Base Mode**: Runs immediately with Python 3 stdlib + FFmpeg (`make tracker` or `python3 service/server.py --replace`).
- **macOS Native Apple Vision ANE**: Run `make setup-apple` (~2s `swiftc`) to unlock **zero-download** 3D Body Pose (17 metric 3D joints in meters), Hand Pose, Face Landmarks, and Person Segmentation on Apple Neural Engine!
- **Optional Python CV & SOTA Packs**:
  - `make setup` — installs `.venv-tracker/` with OpenCV, MediaPipe, NumPy, ONNX Runtime.
  - `make setup-sota` — installs `rtmlib` (`RTMW3D`), `mlx` (Apple Silicon), and `pyelsed` (`ELSED`).
  - `python3 service/scripts/fetch_models.py --list` — inspects/downloads optional ONNX/CoreML model weights (`Depth Anything V3`, `WiLoR-mini`, `L2CS-Net Gaze`, `EdgeTAM`, `NeuFlow v2`, `DSINE`, `Apple Depth Pro 2`).
- **Universal External Ingest**: Push live `SpatialFrame v1` JSON patches from any experimental Python/PyTorch/Swift/Rust worker to `POST http://127.0.0.1:8770/api/frame` and stream them immediately to subscribers on `GET /api/stream` (SSE).

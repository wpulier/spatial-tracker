"""Isolated Local-First Custom Training Engine (`service/trainer/`).

Strict process boundary:
- Lightweight control/metadata modules (`dataset_split.py`, `tape_reader.py`, `custom_registry.py`,
  `job_manager.py`, `http_api.py`) use Python stdlib + numpy ONLY and NEVER import `torch`,
  `onnx`, `onnxruntime`, `ultralytics`, or `torchvision` inside the `:8770` Hub parent.
- Heavy ML training executes strictly inside ephemeral `service/trainer/worker.py` subprocesses.
"""

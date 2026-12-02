.DEFAULT_GOAL := tracker
.PHONY: tracker studio studio-build stop status logs setup setup-apple setup-sota setup-all manifest-sync manifest-check bench eval-footage audit stress test check dataset-list dataset-forge dataset-verify dataset-eval dataset-seed-img7850 new-project proposals help

TRACKER_PY := $(shell [ -x .venv-tracker/bin/python3 ] && echo .venv-tracker/bin/python3 || echo python3)
SETUP_PY := $(shell command -v /opt/homebrew/bin/python3.12 || command -v /opt/homebrew/bin/python3.11 || command -v python3.12 || command -v python3.11 || command -v python3)

## Start standalone Spatial Perception Router (:8770, WS :8771, VMC :39539, SRT :9720, XML :8772, Studio :8770/studio)
tracker:
	@if [ "$$(uname -s)" = "Darwin" ] && [ -f service/native/apple-vision-worker/main.swift ] && \
	    [ ! -x service/native/apple-vision-worker/apple-vision-worker ] && command -v swiftc >/dev/null 2>&1; then \
		$(MAKE) setup-apple; \
	fi
	@if [ ! -f studio/dist/index.html ] && [ -d node_modules ]; then \
		npm run studio:build; \
	fi
	@$(TRACKER_PY) service/server.py --replace

## Start Spatial Tracker Studio Vite HMR dev server (:8775, connects to :8770)
studio:
	@npm run studio

## Build static Spatial Tracker Studio SPA served directly at http://127.0.0.1:8770/studio/
studio-build:
	@npm run studio:build

## Stop any running Spatial Perception Router (:8770), ANE worker, or SRT listener
stop:
	@for port in 8770 8772; do \
		pids=$$(lsof -tiTCP:$$port -sTCP:LISTEN 2>/dev/null || true); \
		if [ -n "$$pids" ]; then kill -TERM $$pids 2>/dev/null || true; fi; \
	done
	@pkill -TERM -f "spatial-tracker/service/server.py" 2>/dev/null || true
	@pkill -TERM -f "spatial-tracker/service/ml_worker.py" 2>/dev/null || true
	@pkill -TERM -f "apple-vision-worker" 2>/dev/null || true
	@pkill -TERM -f "srt://0.0.0.0:9720" 2>/dev/null || true
	@sleep 0.3
	@echo "Stopped Spatial Tracker Router (:8770), ANE worker, and SRT listeners."

## Quick live health probe
status:
	@curl -fsS http://127.0.0.1:8770/api/health 2>/dev/null || echo "Spatial Tracker (:8770) is NOT LIVE — run 'make' to start."

## Pretty-print recent structured hub logs from ~/.spatial-tracker/logs/hub.jsonl
logs:
	@$(TRACKER_PY) -c "import json, os, pathlib; p = pathlib.Path(os.environ.get('SPATIAL_TRACKER_DATA_DIR') or (pathlib.Path.home() / '.spatial-tracker')) / 'logs' / 'hub.jsonl'; lines = p.read_text(encoding='utf-8', errors='replace').splitlines()[-60:] if p.is_file() else []; print('No hub logs yet at', p) if not lines else [print('%s [%-5s] %s.%s: %s%s' % (e.get('iso','')[11:23], str(e.get('level','info')).upper(), e.get('source','hub'), e.get('event',''), e.get('message',''), (' (x%d)' % e['repeatCount']) if e.get('repeatCount', 1) > 1 else '')) for raw in lines for e in [json.loads(raw)]]"

## Create .venv-tracker and install core CV/ONNX extras (OpenCV/MediaPipe/ORT)
setup:
	@$(SETUP_PY) -m venv .venv-tracker
	@.venv-tracker/bin/pip install --upgrade pip
	@.venv-tracker/bin/pip install -r service/requirements-cv.txt
	@echo "Core Spatial Tracker CV environment ready in .venv-tracker/ ($$(.venv-tracker/bin/python3 --version))"

## Compile macOS native Apple Vision ANE + CoreML worker (~2s, zero weights)
setup-apple:
	@if [ "$$(uname -s)" != "Darwin" ]; then \
		echo "Skipping Apple Vision ANE worker (macOS-only; browser WebGPU + ONNX/Python still available)."; \
		exit 0; \
	fi
	@command -v swiftc >/dev/null || { echo "Xcode Command Line Tools (swiftc) required on macOS (run: xcode-select --install)."; exit 1; }
	@swiftc -O -framework Vision -framework CoreImage -framework ImageIO -framework Foundation -framework AVFoundation -framework CoreMedia -framework CoreML \
		service/native/apple-vision-worker/main.swift \
		-o service/native/apple-vision-worker/apple-vision-worker
	@echo "Compiled macOS native 60fps Apple Vision ANE + CoreML worker!"

## Install SOTA plugins (rtmlib/RTMW3D, Ultralytics, InsightFace, Transformers, MLX)
setup-sota: setup
	@.venv-tracker/bin/pip install -r service/requirements-sota.txt
	@echo "SOTA plugins installed!"

## Full first-time setup: Node deps + Studio build + Apple ANE + .venv-tracker + SOTA weights
setup-all: setup-apple setup-sota
	@npm ci || npm install
	@npm run studio:build
	@.venv-tracker/bin/python3 service/scripts/fetch_models.py --all
	@echo "All SOTA models & Studio ready! Run 'make' to launch http://127.0.0.1:8770/studio/"

## Regenerate canonical manifest/spatial-tracker-manifest.json & src/core/generated-manifest.ts
manifest-sync:
	@$(TRACKER_PY) service/scripts/export_manifest.py

## Verify manifest/spatial-tracker-manifest.json & src/core/generated-manifest.ts have zero drift
manifest-check:
	@$(TRACKER_PY) service/scripts/export_manifest.py --check

## Headless 12-domain backend benchmark scorecard
bench:
	@$(TRACKER_PY) service/scripts/benchmark_suite.py --runs 4

## Full-stack footage replay & layer-attributed diagnostics (pass DATASET=/path/to/dataset)
eval-footage:
	@if [ -z "$(DATASET)" ]; then \
		echo "Usage: make eval-footage DATASET=/path/to/dataset [ENGINE=backend:mediapipe-hands,backend:apple-vision-hands]"; \
		exit 1; \
	fi
	@node scripts/eval-footage.mjs "$(DATASET)" $(if $(ENGINE),--engine "$(ENGINE)",) $(ARGS)

## Hardware model availability & contract audit
audit:
	@$(TRACKER_PY) service/scripts/audit_models.py

## Live HTTP/1.1 keep-alive + 3-lane contention + --replace stress suite
stress:
	@$(TRACKER_PY) service/scripts/stress_push.py --live

## Run SDK TypeScript tests + Python Perception Router unit tests
test:
	@npm run test
	@$(TRACKER_PY) -m unittest discover -s service/tests -v

## Full verification: Manifest parity + TypeScript typecheck + Vitest + Studio build + Python Router tests
check:
	@$(MAKE) manifest-check
	@npm run check
	@npm run studio:build
	@$(TRACKER_PY) -m unittest discover -s service/tests -v

## List all Ground-Truth Datasets across untagged / staging / verified
dataset-list:
	@$(TRACKER_PY) service/datasets/cli.py list

## Run A-Z Ground-Truth Forge on a dataset (usage: make dataset-forge ID=<id>)
dataset-forge:
	@$(TRACKER_PY) service/datasets/cli.py forge "$(ID)"

## Run Quality Rubric gate & promote dataset to verified (usage: make dataset-verify ID=<id>)
dataset-verify:
	@$(TRACKER_PY) service/datasets/cli.py verify "$(ID)"

## Score Truth vs Actual trace (usage: make dataset-eval ID=<id> [TRACE=/path/to/trace.json])
dataset-eval:
	@$(TRACKER_PY) service/datasets/cli.py eval "$(ID)" $(if $(TRACE),--trace "$(TRACE)",) $(if $(SOURCE),--source "$(SOURCE)",)

## Non-destructively seed the 3.5x verified IMG_7850 benchmark into ~/.spatial-tracker/datasets/verified/
dataset-seed-img7850:
	@$(TRACKER_PY) service/datasets/cli.py seed-ref --dir /Users/willpulier/Desktop/telescopemotorref --id telescope-hand-gestures-01 --title "IMG_7850 — Hand Gestures Golden Benchmark #1"

## Open the blind 50-frame human spot-checker for a frame-exact dataset (usage: make dataset-spotcheck ID=telescope-hand-gestures-01)
dataset-spotcheck:
	@$(TRACKER_PY) service/datasets/spotcheck_cli.py "$(or $(ID),telescope-hand-gestures-01)"

new-project:
	@if [ -z "$(NAME)" ]; then node scripts/create-project.mjs --help; else node scripts/create-project.mjs "$(NAME)" $(ARGS); fi

proposals:
	@node scripts/triage-proposals.mjs $(ARGS)

help:
	@echo "Spatial Tracker — Standalone Real-Time Perception Hub (:8770) & @spatial-tracker/sdk"
	@echo ""
	@echo "  make              Start Perception Router (:8770) + Studio (http://127.0.0.1:8770/studio/)"
	@echo "  make studio       Start Studio Vite HMR dev server (:8775)"
	@echo "  make studio-build Build static Studio SPA into studio/dist/"
	@echo "  make status       Check whether :8770 is live"
	@echo "  make logs         Print recent structured logs (~/.spatial-tracker/logs/hub.jsonl)"
	@echo "  make stop         Cleanly stop :8770, ANE worker, and SRT listeners"
	@echo "  make setup-all    Full setup: Apple ANE + .venv-tracker + SOTA weights + Studio build"
	@echo "  make check        Run typecheck, Vitest, Studio build, and Python Router unit tests"
	@echo "  make bench        Run headless 12-domain benchmark scorecard"
	@echo "  make audit        Audit all local backend models"

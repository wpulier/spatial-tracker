"""HTTP endpoints for `/api/trainer/*` mounted on `:8770` Hub.

Strictly lightweight (ZERO torch/onnx/onnxruntime/ultralytics imports in the Hub parent).
All mutating endpoints enforce `_require_trusted_control_request()` (strict loopback Origin +
`X-SpatialTracker: control` header).
"""
from __future__ import annotations

import base64
from http import HTTPStatus
import importlib.util
from pathlib import Path
import shutil
from typing import Any
import urllib.parse

from datasets.studies import study_dir as resolve_study_dir
from trainer.custom_registry import delete_custom_model, get_custom_model, load_custom_models
from trainer.dataset_interop import (
    export_study_boxes_zip,
    import_external_onnx_detector,
    split_box_clips,
    summarize_study_boxes,
)
from trainer.dataset_split import validate_clip_split
from trainer.job_manager import TrainerJobManager


class TrainerHttpApi:
    def __init__(
        self,
        *,
        router: Any,
        vault_root: Path,
        data_dir: Path | None = None,
    ) -> None:
        self.router = router
        self.vault_root = vault_root
        self.data_dir = data_dir
        self.jobs = TrainerJobManager(
            broadcast_cb=router.broadcast_control_event,
            on_models_changed_cb=router.sync_custom_models,
            data_dir=data_dir,
        )

    def stop(self) -> None:
        self.jobs.stop()

    def handle_get(self, handler: Any, path: str, query: dict[str, list[str]]) -> bool:
        if not path.startswith("/api/trainer"):
            return False

        if path in ("/api/trainer/engines", "/api/trainer/engines/"):
            # Pure importlib.util.find_spec probe — zero heavy ML imports in Hub parent!
            has_ultra = importlib.util.find_spec("ultralytics") is not None
            has_rfdetr = importlib.util.find_spec("rfdetr") is not None
            has_torch = importlib.util.find_spec("torch") is not None
            has_coremltools = importlib.util.find_spec("coremltools") is not None
            ane_ready = bool(getattr(self.router, "_apple_vision", None) and self.router._apple_vision.available())
            handler._send_json(
                {
                    "ok": True,
                    "coremlExportAvailable": has_coremltools,
                    "nativeAneWorkerReady": ane_ready,
                    "engines": [
                        {
                            "id": "yolo26n",
                            "label": "YOLO26n (Local MPS · NMS-free ONNX)",
                            "available": has_ultra,
                            "hasMasks": False,
                            "default": True,
                        },
                        {
                            "id": "yolo11n",
                            "label": "YOLO11n (Local MPS · ONNX)",
                            "available": has_ultra,
                            "hasMasks": False,
                        },
                        {
                            "id": "yolo26n-seg",
                            "label": "YOLO26n-Seg (Boxes + Masks)",
                            "available": has_ultra,
                            "hasMasks": True,
                        },
                        {
                            "id": "rf-detr-nano",
                            "label": "RF-DETR Nano (Optional Apache-2.0)",
                            "available": has_rfdetr,
                            "hasMasks": False,
                            "optional": True,
                        },
                        {
                            "id": "tiny-onnx",
                            "label": "Tiny Local Detector (Fast Offline Test)",
                            "available": has_torch,
                            "hasMasks": False,
                        },
                    ],
                }
            )
            return True

        if path in ("/api/trainer/jobs", "/api/trainer/jobs/"):
            handler._send_json({"ok": True, "jobs": self.jobs.list_jobs()})
            return True

        if path.startswith("/api/trainer/jobs/"):
            jid = urllib.parse.unquote(path[len("/api/trainer/jobs/"):]).strip("/")
            job = self.jobs.get_job(jid)
            if job is None:
                handler._send_json({"ok": False, "error": f"Unknown trainer job: {jid}"}, HTTPStatus.NOT_FOUND)
                return True
            handler._send_json({"ok": True, "job": job})
            return True

        if path in ("/api/trainer/models", "/api/trainer/models/"):
            project_filter = (query.get("projectId") or [None])[0]
            models = load_custom_models(self.data_dir)
            if project_filter:
                pf = project_filter.strip().lower()
                models = [m for m in models if str(m.get("projectId") or "").lower() == pf]
            handler._send_json({"ok": True, "models": models})
            return True

        if path.startswith("/api/trainer/studies/") and path.endswith("/split-preview"):
            rest = path[len("/api/trainer/studies/") : -len("/split-preview")].strip("/")
            parts = [urllib.parse.unquote(p) for p in rest.split("/") if p]
            if len(parts) != 3:
                handler._send_json(
                    {"ok": False, "error": "Expected /api/trainer/studies/<project>/<surface>/<study>/split-preview"},
                    HTTPStatus.BAD_REQUEST,
                )
                return True
            try:
                sdir = resolve_study_dir(self.vault_root, parts[0], parts[1], parts[2])
                split = validate_clip_split(sdir / "footage")
                handler._send_json(
                    {
                        "ok": True,
                        "trainClipIds": split.train_clip_ids,
                        "evalClipIds": split.eval_clip_ids,
                        "clipStatuses": split.clip_statuses,
                        "promotable": split.promotable,
                        "promotableBlockers": split.promotable_blockers,
                    }
                )
            except Exception as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
            return True

        if path.startswith("/api/trainer/studies/") and path.endswith("/boxes-summary"):
            rest = path[len("/api/trainer/studies/") : -len("/boxes-summary")].strip("/")
            parts = [urllib.parse.unquote(p) for p in rest.split("/") if p]
            if len(parts) != 3:
                handler._send_json(
                    {"ok": False, "error": "Expected /api/trainer/studies/<project>/<surface>/<study>/boxes-summary"},
                    HTTPStatus.BAD_REQUEST,
                )
                return True
            try:
                sdir = resolve_study_dir(self.vault_root, parts[0], parts[1], parts[2])
                summary = summarize_study_boxes(sdir)
                split_info = None
                try:
                    sp = split_box_clips(sdir)
                    split_info = {
                        "trainClipIds": sp.train_clip_ids,
                        "evalClipIds": sp.eval_clip_ids,
                        "promotable": sp.promotable,
                        "promotableBlockers": sp.promotable_blockers,
                    }
                except ValueError:
                    split_info = None
                handler._send_json({**summary, "split": split_info})
            except Exception as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
            return True

        if path.startswith("/api/trainer/studies/") and path.endswith("/export"):
            rest = path[len("/api/trainer/studies/") : -len("/export")].strip("/")
            parts = [urllib.parse.unquote(p) for p in rest.split("/") if p]
            if len(parts) != 3:
                handler._send_json(
                    {"ok": False, "error": "Expected /api/trainer/studies/<project>/<surface>/<study>/export"},
                    HTTPStatus.BAD_REQUEST,
                )
                return True
            fmt = str((query.get("format") or ["coco"])[0]).strip().lower()
            try:
                sdir = resolve_study_dir(self.vault_root, parts[0], parts[1], parts[2])
                zip_bytes, _meta = export_study_boxes_zip(sdir, fmt=fmt)
            except Exception as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            fname = f"{parts[0]}-{parts[2]}-{fmt}.zip"
            handler.send_response(HTTPStatus.OK)
            handler._send_cors_pna()
            handler.send_header("Content-Type", "application/zip")
            handler.send_header("Content-Disposition", f'attachment; filename="{fname}"')
            handler.send_header("Cache-Control", "no-store")
            handler.send_header("Content-Length", str(len(zip_bytes)))
            handler.end_headers()
            handler.wfile.write(zip_bytes)
            return True

        return False

    def handle_post(self, handler: Any, path: str, body: dict[str, Any]) -> bool:
        if not path.startswith("/api/trainer"):
            return False
        if not handler._require_trusted_control_request():
            return True

        if path == "/api/trainer/temporal":
            project_id = str(body.get("projectId") or "").strip().lower()
            surface = str(body.get("surface") or "main").strip().lower()
            study_id = str(body.get("studyId") or body.get("study") or "").strip().lower()
            if not project_id or not study_id:
                handler._send_json({"ok": False, "error": "projectId and studyId are required"}, HTTPStatus.BAD_REQUEST)
                return True
            try:
                sdir = resolve_study_dir(self.vault_root, project_id, surface, study_id)
                validate_clip_split(
                    sdir / "footage",
                    body.get("trainClipIds"),
                    body.get("evalClipIds"),
                )
            except Exception as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True

            res = self.jobs.start_job(
                "temporal",
                {
                    "studyDir": str(sdir),
                    "projectId": project_id,
                    "surface": surface,
                    "studyId": study_id,
                    "modelName": str(body.get("modelName") or f"{project_id}-{study_id}"),
                    "featureProfile": str(body.get("featureProfile") or "hand-v1"),
                    "trainClipIds": body.get("trainClipIds"),
                    "evalClipIds": body.get("evalClipIds"),
                    "classes": body.get("classes"),
                    "windowSize": int(body.get("windowSize") or 24),
                    "stride": int(body.get("stride") or 2),
                    "epochs": int(body.get("epochs") or 25),
                    "batchSize": int(body.get("batchSize") or 32),
                    **({"learningRate": float(body["learningRate"])} if isinstance(body.get("learningRate"), (int, float)) else {}),
                },
            )
            handler._send_json(res, HTTPStatus(int(res.get("status", 202 if res.get("ok") else 400))))
            return True

        if path == "/api/trainer/fewshot":
            project_id = str(body.get("projectId") or "studio").strip().lower()
            model_name = str(body.get("modelName") or f"{project_id}-fewshot").strip()
            raw_samples = body.get("samples") if isinstance(body.get("samples"), list) else []
            validated_samples: list[dict[str, Any]] = []
            allowed_roots = [self.data_dir.resolve(), self.vault_root.resolve()]
            for item in raw_samples:
                if not isinstance(item, dict):
                    continue
                img_raw = str(item.get("imagePath") or "").strip()
                if img_raw:
                    try:
                        img_resolved = Path(img_raw).expanduser().resolve()
                        if not any(
                            img_resolved == r or r in img_resolved.parents
                            for r in allowed_roots
                        ):
                            handler._send_json(
                                {"ok": False, "error": "sample imagePath must reside inside tracker data or vault directory"},
                                HTTPStatus.BAD_REQUEST,
                            )
                            return True
                    except Exception:
                        handler._send_json({"ok": False, "error": "Invalid sample imagePath"}, HTTPStatus.BAD_REQUEST)
                        return True
                validated_samples.append(item)
            res = self.jobs.start_job(
                "fewshot",
                {
                    "projectId": project_id,
                    "modelName": model_name,
                    "samples": validated_samples,
                    "epochs": int(body.get("epochs") or 20),
                },
            )
            handler._send_json(res, HTTPStatus(int(res.get("status", 202 if res.get("ok") else 400))))
            return True

        if path == "/api/trainer/detector":
            project_id = str(body.get("projectId") or "").strip().lower()
            surface = str(body.get("surface") or "main").strip().lower()
            study_id = str(body.get("studyId") or body.get("study") or "").strip().lower()
            if not project_id or not study_id:
                handler._send_json({"ok": False, "error": "projectId and studyId are required"}, HTTPStatus.BAD_REQUEST)
                return True
            try:
                sdir = resolve_study_dir(self.vault_root, project_id, surface, study_id)
                split_box_clips(sdir, body.get("trainClipIds"), body.get("evalClipIds"))
            except Exception as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            res = self.jobs.start_job(
                "detector",
                {
                    "studyDir": str(sdir),
                    "projectId": project_id,
                    "surface": surface,
                    "studyId": study_id,
                    "modelName": str(body.get("modelName") or f"{project_id}-{study_id}-detector"),
                    "engine": str(body.get("engine") or "yolo26n"),
                    "trainClipIds": body.get("trainClipIds"),
                    "evalClipIds": body.get("evalClipIds"),
                    "epochs": int(body.get("epochs") or 15),
                    "imgsz": int(body.get("imgsz") or 416),
                },
            )
            handler._send_json(res, HTTPStatus(int(res.get("status", 202 if res.get("ok") else 400))))
            return True

        if path == "/api/trainer/models/import":
            project_id = str(body.get("projectId") or "studio").strip().lower()
            model_name = str(body.get("modelName") or "imported-detector").strip()
            classes_raw = body.get("classes")
            if isinstance(classes_raw, str):
                classes = [c.strip() for c in classes_raw.split(",") if c.strip()]
            elif isinstance(classes_raw, list):
                classes = [str(c).strip() for c in classes_raw if str(c).strip()]
            else:
                classes = []
            raw_bytes = body.get("_rawOnnxBytes")
            if isinstance(raw_bytes, (bytes, bytearray)):
                onnx_bytes = bytes(raw_bytes)
            else:
                raw_b64 = str(body.get("onnxBase64") or "").strip()
                if "," in raw_b64 and raw_b64.startswith("data:"):
                    raw_b64 = raw_b64.split(",", 1)[1]
                try:
                    onnx_bytes = base64.b64decode(raw_b64, validate=True)
                except Exception as exc:
                    handler._send_json({"ok": False, "error": f"Invalid onnxBase64: {exc}"}, HTTPStatus.BAD_REQUEST)
                    return True
            try:
                res = import_external_onnx_detector(
                    onnx_bytes=onnx_bytes,
                    model_name=model_name,
                    project_id=project_id,
                    classes=classes,
                    output_format=str(body.get("outputFormat") or "auto"),
                    input_size=int(body["inputSize"]) if isinstance(body.get("inputSize"), (int, float)) else None,
                    data_dir=self.data_dir,
                )
            except Exception as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            self.router.sync_custom_models()
            handler._send_json(res, HTTPStatus.OK)
            return True

        if path.startswith("/api/trainer/jobs/") and path.endswith("/cancel"):
            jid = urllib.parse.unquote(path[len("/api/trainer/jobs/") : -len("/cancel")]).strip("/")
            res = self.jobs.cancel_job(jid)
            handler._send_json(res, HTTPStatus(int(res.get("status", 200))))
            return True

        if path.startswith("/api/trainer/models/") and path.endswith("/promote"):
            mid = urllib.parse.unquote(path[len("/api/trainer/models/") : -len("/promote")]).strip("/")
            res = self._promote_model(mid, body)
            handler._send_json(res, HTTPStatus(int(res.get("status", 200 if res.get("ok") else 400))))
            return True

        return False

    def handle_delete(self, handler: Any, path: str) -> bool:
        if not path.startswith("/api/trainer/models/"):
            return False
        if not handler._require_trusted_control_request():
            return True
        mid = urllib.parse.unquote(path[len("/api/trainer/models/"):]).strip("/")
        deleted = delete_custom_model(mid, self.data_dir)
        if not deleted:
            handler._send_json({"ok": False, "error": f"Custom model not found: {mid}"}, HTTPStatus.NOT_FOUND)
            return True
        self.router.sync_custom_models()
        handler._send_json({"ok": True, "deletedId": mid, "models": load_custom_models(self.data_dir)})
        return True

    def _promote_model(self, model_id: str, body: dict[str, Any]) -> dict[str, Any]:
        entry = get_custom_model(model_id, self.data_dir)
        if entry is None:
            return {"ok": False, "status": 404, "error": f"Custom model '{model_id}' not found"}

        allow_exploratory = bool(body.get("allowExploratory", False))
        if not entry.get("promotable") and not allow_exploratory:
            blockers = entry.get("promotableBlockers") or ["Model did not pass VALID held-out gold evaluation"]
            return {
                "ok": False,
                "status": 400,
                "error": "; ".join(str(b) for b in blockers),
                "promotableBlockers": blockers,
            }

        target_pid = str(body.get("projectId") or entry.get("projectId") or "").strip().lower()
        proj_res = self.router.get_project(target_pid)
        if not proj_res.get("ok") or not isinstance(proj_res.get("project"), dict):
            return {"ok": False, "status": 404, "error": f"Target project '{target_pid}' is not registered"}
        project = proj_res["project"]

        repo_raw = str(project.get("repoPath") or "").strip()
        if not repo_raw:
            return {"ok": False, "status": 400, "error": f"Project '{target_pid}' does not declare repoPath"}
        repo_root = Path(repo_raw).expanduser().resolve()
        if not repo_root.is_dir():
            return {"ok": False, "status": 400, "error": f"Project repoPath does not exist: {repo_root}"}

        onnx_src = Path(str(entry.get("onnxPath") or ""))
        meta_src = Path(str(entry.get("metaPath") or ""))
        if not onnx_src.is_file():
            return {"ok": False, "status": 404, "error": f"ONNX file missing: {onnx_src}"}

        from trainer.exemplar_packs import sanitize_slug

        slug = sanitize_slug(str(entry.get("slug") or model_id.split(":")[-1]), "custom-model")
        dest_dir = (repo_root / "public" / "tracker-models").resolve()
        try:
            dest_dir.relative_to(repo_root)
        except ValueError:
            return {"ok": False, "status": 400, "error": "Invalid public/tracker-models destination"}

        onnx_dest = (dest_dir / f"{slug}.onnx").resolve()
        meta_dest = (dest_dir / f"{slug}.meta.json").resolve()
        try:
            onnx_dest.relative_to(dest_dir)
            meta_dest.relative_to(dest_dir)
        except ValueError:
            return {"ok": False, "status": 400, "error": "Invalid model artifact filename"}

        # Write project defaults FIRST (409-safe!) so a 409 Conflict never leaves untracked
        # `.onnx` files copied into `<repo>/public/tracker-models/`!
        write_res = None
        if project.get("defaultsPath"):
            rel_bundle = f"/tracker-models/{slug}.onnx"
            cal_over = dict(project.get("calibrationOverrides") or {})
            mp_over = dict(project.get("modelParamOverrides") or {})
            mp_over[model_id] = {
                "bundleUrl": rel_bundle,
                "metaUrl": f"/tracker-models/{slug}.meta.json",
                "kind": entry.get("kind"),
                "classes": list(entry.get("classes") or []),
                **({"enabled": True} if entry.get("kind") == "custom-temporal" else {}),
                **({"featureProfile": entry.get("featureProfile")} if entry.get("featureProfile") else {}),
                **({"inputSize": entry.get("inputSize")} if entry.get("inputSize") else {}),
                **({"outputFormat": entry.get("outputFormat")} if entry.get("outputFormat") else {}),
            }
            patch: dict[str, Any] = {
                "modelParamOverrides": mp_over,
                "calibrationOverrides": cal_over,
            }
            if entry.get("kind") in ("custom-detector", "custom-fewshot"):
                cats = list(project.get("categories") or ["hands"])
                if "objects" not in cats:
                    cats.append("objects")
                    patch["categories"] = cats
                mod_over = dict(project.get("modelOverrides") or {})
                mod_over["objects"] = model_id
                patch["modelOverrides"] = mod_over
            write_res = self.router.write_project_defaults_to_repo(
                target_pid,
                {
                    "expectedBundledHash": body.get("expectedBundledHash"),
                    "force": bool(body.get("force", False)),
                    "patch": patch,
                },
            )
            if write_res.get("conflict"):
                return write_res

        dest_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(onnx_src, onnx_dest)
        if meta_src.is_file():
            shutil.copy2(meta_src, meta_dest)

        return {
            "ok": True,
            "status": 200,
            "modelId": model_id,
            "projectId": target_pid,
            "copiedOnnxPath": str(onnx_dest),
            "copiedMetaPath": str(meta_dest) if meta_dest.is_file() else None,
            "publicUrl": f"/tracker-models/{slug}.onnx",
            "writeDefaults": write_res,
        }

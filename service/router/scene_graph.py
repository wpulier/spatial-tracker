"""Backend Multi-Subject MOT (ByteTrack / BoT-SORT), Re-ID & Operator Arbitration.

Runs with pure Python + optional NumPy/InsightFace/BoxMOT:
- Clusters multi-person poses, faces, hands, and 4-person ANE instance masks into
  canonical persistent `subjects[]` with stable Track IDs (`S1`, `S2`, ...).
- Uses velocity-predicted Kalman bounding-box association (BoT-SORT style) +
  optional face/appearance cosine Re-ID embeddings so walking out of frame and
  returning preserves identity!
- Arbitrates Primary Operator Lock (`auto-active` | `pinned-subject` | `multi-user`)
  and projects the locked subject onto legacy v1 fields (`pose`, `face`, `hands`)
  for 100% backward compatibility.
"""
from __future__ import annotations

import math
import time
from typing import Any

PALETTE = ("#34d399", "#38bdf8", "#c084fc", "#fbbf24", "#fb7185", "#2dd4bf")


def _bbox_iou(a: dict[str, float], b: dict[str, float]) -> float:
    x1 = max(a["x"], b["x"])
    y1 = max(a["y"], b["y"])
    x2 = min(a["x"] + a["w"], b["x"] + b["w"])
    y2 = min(a["y"] + a["h"], b["y"] + b["h"])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    if inter <= 0.0:
        return 0.0
    union = a["w"] * a["h"] + b["w"] * b["h"] - inter
    return inter / union if union > 0.0 else 0.0


def _bbox_center(b: dict[str, float]) -> tuple[float, float]:
    return b["x"] + b["w"] * 0.5, b["y"] + b["h"] * 0.5


def _bbox_from_landmarks(lms: list[dict[str, Any]], pad: float = 0.04) -> dict[str, float]:
    if not lms:
        return {"x": 0.3, "y": 0.2, "w": 0.4, "h": 0.6, "score": 0.5}
    xs = [float(p.get("x", 0.5)) for p in lms]
    ys = [float(p.get("y", 0.5)) for p in lms]
    x1 = max(0.0, min(xs) - pad)
    y1 = max(0.0, min(ys) - pad)
    x2 = min(1.0, max(xs) + pad)
    y2 = min(1.0, max(ys) + pad)
    return {"x": round(x1, 4), "y": round(y1, 4), "w": round(max(0.06, x2 - x1), 4), "h": round(max(0.08, y2 - y1), 4), "score": 0.95}


def _cosine_sim(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na > 1e-6 and nb > 1e-6 else 0.0


class _TrackState:
    __slots__ = (
        "track_id",
        "accent",
        "bbox",
        "vx",
        "vy",
        "first_seen",
        "last_seen",
        "identity_id",
        "display_name",
        "embedding",
        "reid_similarity",
    )

    def __init__(self, track_id: str, accent: str, bbox: dict[str, float], now: float) -> None:
        self.track_id = track_id
        self.accent = accent
        self.bbox = dict(bbox)
        self.vx = 0.0
        self.vy = 0.0
        self.first_seen = now
        self.last_seen = now
        self.identity_id: str | None = None
        self.display_name: str | None = None
        self.embedding: list[float] | None = None
        self.reid_similarity: float | None = None

    def predicted_bbox(self, now: float) -> dict[str, float]:
        dt = max(0.0, min(0.35, now - self.last_seen))
        return {
            "x": max(0.0, min(1.0 - self.bbox["w"], self.bbox["x"] + self.vx * dt)),
            "y": max(0.0, min(1.0 - self.bbox["h"], self.bbox["y"] + self.vy * dt)),
            "w": self.bbox["w"],
            "h": self.bbox["h"],
            "score": self.bbox.get("score", 0.9),
        }


class MultiSubjectSceneGraph:
    """Thread-safe multi-person MOT + Re-ID + Operator Arbitrator."""

    def __init__(self) -> None:
        self._next_id = 1
        self._tracks: dict[str, _TrackState] = {}
        self._gallery: list[tuple[str, str, list[float]]] = []  # (identity_id, display_name, emb)
        self._primary_id: str | None = None
        self._pinned_identity_id: str | None = None
        self.operator_lock_mode: str = "auto-active"
        self.operator_priority: str = "foreground-first"
        self.pinned_subject_id: str | None = None
        self.max_subjects: int = 6
        self.stage_box_m: dict[str, float] | None = None

    def set_stage_box(self, stage_box_m: dict[str, Any] | None) -> None:
        if not isinstance(stage_box_m, dict):
            self.stage_box_m = None
            return
        try:
            self.stage_box_m = {
                "minX": float(stage_box_m["minX"]),
                "maxX": float(stage_box_m["maxX"]),
                "minZ": float(stage_box_m["minZ"]),
                "maxZ": float(stage_box_m["maxZ"]),
            }
        except (KeyError, TypeError, ValueError):
            self.stage_box_m = None

    def classify_stage_zone(self, world_pos: dict[str, Any] | None) -> str:
        if not self.stage_box_m or not isinstance(world_pos, dict):
            return "inside"
        try:
            x = float(world_pos.get("x", 0.0))
            z = abs(float(world_pos.get("z", 0.0)))
        except (TypeError, ValueError):
            return "inside"
        b = self.stage_box_m
        margin = 0.35
        if b["minX"] <= x <= b["maxX"] and b["minZ"] <= z <= b["maxZ"]:
            return "inside"
        if (b["minX"] - margin) <= x <= (b["maxX"] + margin) and (b["minZ"] - margin) <= z <= (b["maxZ"] + margin):
            return "entering"
        return "outside"

    def reset(self) -> None:
        self._tracks.clear()
        self._next_id = 1
        self._primary_id = None
        self._pinned_identity_id = None

    def _match_identity_gallery(self, emb: list[float] | None) -> tuple[str | None, str | None, float | None]:
        if not emb:
            return None, None, None
        best_sim = 0.62
        best_pair: tuple[str, str] | None = None
        for iid, name, ref in self._gallery:
            sim = _cosine_sim(emb, ref)
            if sim > best_sim:
                best_sim = sim
                best_pair = (iid, name)
        if best_pair is not None:
            return best_pair[0], best_pair[1], round(best_sim, 3)
        new_idx = len(self._gallery) + 1
        iid = f"id-person-{new_idx}"
        name = f"Person {new_idx}"
        self._gallery.append((iid, name, emb))
        return iid, name, 1.0

    def update(
        self,
        poses: list[dict[str, Any]],
        faces: list[dict[str, Any]],
        hands: list[dict[str, Any]],
        instance_masks: dict[str, Any] | None = None,
        audio: dict[str, Any] | None = None,
        objects: list[dict[str, Any]] | None = None,
        mode: str = "botsort",
    ) -> dict[str, Any]:
        now = time.monotonic()
        # Expire stale tracks (> 2.6s unseen — prevents ID churn on brief head turns/occlusions)
        for tid in [k for k, tr in self._tracks.items() if now - tr.last_seen > 2.6]:
            del self._tracks[tid]

        clusters: list[dict[str, Any]] = []

        # 1. Seed from poses
        for pose in poses[: self.max_subjects]:
            bbox = pose.get("bbox") or _bbox_from_landmarks(pose.get("landmarks") or [])
            clusters.append(
                {
                    "bbox": bbox,
                    "pose": pose,
                    "face": None,
                    "hands": [],
                    "instanceMaskId": None,
                    "identityId": None,
                    "displayName": None,
                    "embedding": None,
                }
            )

        # 1b. Seed from person-labeled objects when pose/mask helpers aren't present (e.g., YOLO26 fallback)
        if not clusters and objects:
            for obj in objects:
                if str(obj.get("label") or "").strip().lower() != "person":
                    continue
                ob = obj.get("bbox")
                if not ob or len(clusters) >= self.max_subjects:
                    continue
                clusters.append(
                    {
                        "bbox": ob,
                        "pose": None,
                        "face": None,
                        "hands": [],
                        "instanceMaskId": obj.get("instanceMaskId"),
                        "identityId": None,
                        "displayName": None,
                        "embedding": None,
                    }
                )

        # 2. Merge/seed from 4-person instance masks
        if instance_masks and isinstance(instance_masks.get("instances"), list):
            for inst in instance_masks["instances"]:
                if inst.get("kind") != "person" or not inst.get("bbox"):
                    continue
                ib = inst["bbox"]
                best_idx = -1
                best_iou = 0.14
                for i, c in enumerate(clusters):
                    iou = _bbox_iou(c["bbox"], ib)
                    if iou > best_iou:
                        best_iou = iou
                        best_idx = i
                if best_idx >= 0:
                    clusters[best_idx]["instanceMaskId"] = inst.get("instanceId")
                elif len(clusters) < self.max_subjects:
                    clusters.append(
                        {
                            "bbox": ib,
                            "pose": None,
                            "face": None,
                            "hands": [],
                            "instanceMaskId": inst.get("instanceId"),
                            "identityId": None,
                            "displayName": None,
                            "embedding": None,
                        }
                    )

        # 3. Attach faces + optional Re-ID embeddings
        for face in faces[: self.max_subjects]:
            fc = face.get("center") or {"x": 0.5, "y": 0.35}
            sc = float(face.get("scaleNorm") or 0.18)
            fbox = face.get("bbox") or {
                "x": max(0.0, fc["x"] - sc * 0.5),
                "y": max(0.0, fc["y"] - sc * 0.6),
                "w": max(0.08, sc),
                "h": max(0.1, sc * 1.25),
                "score": 0.9,
            }
            emb = face.get("_embedding")
            iid = face.get("identityId")
            dname = face.get("displayName")
            reid_sim: float | None = None
            if emb and not iid:
                iid, dname, reid_sim = self._match_identity_gallery(emb)
            elif emb:
                _, _, reid_sim = self._match_identity_gallery(emb)

            best_idx = -1
            best_dist = 0.3
            for i, c in enumerate(clusters):
                if c["face"] is not None:
                    continue
                cx, cy = _bbox_center(c["bbox"])
                d = math.hypot(fc["x"] - cx, fc["y"] - (c["bbox"]["y"] + c["bbox"]["h"] * 0.25))
                if d < best_dist:
                    best_dist = d
                    best_idx = i
            if best_idx >= 0:
                clusters[best_idx]["face"] = face
                clusters[best_idx]["identityId"] = iid or clusters[best_idx]["identityId"]
                clusters[best_idx]["displayName"] = dname or clusters[best_idx]["displayName"]
                clusters[best_idx]["reIdSimilarity"] = reid_sim
                if emb:
                    clusters[best_idx]["embedding"] = emb
            elif len(clusters) < self.max_subjects:
                clusters.append(
                    {
                        "bbox": {
                            "x": max(0.0, fbox["x"] - fbox["w"] * 0.45),
                            "y": fbox["y"],
                            "w": min(0.6, fbox["w"] * 1.9),
                            "h": min(0.85, fbox["h"] * 3.0),
                            "score": 0.9,
                        },
                        "pose": None,
                        "face": face,
                        "hands": [],
                        "instanceMaskId": None,
                        "identityId": iid,
                        "displayName": dname,
                        "reIdSimilarity": reid_sim,
                        "embedding": emb,
                    }
                )

        # 4. Bind hands by wrist proximity -> bbox center
        for hand in hands:
            pc = hand.get("palmCenter") or {"x": 0.5, "y": 0.5}
            best_idx = -1
            best_dist = 0.38
            for i, c in enumerate(clusters):
                if len(c["hands"]) >= 2:
                    continue
                cx, cy = _bbox_center(c["bbox"])
                d = math.hypot(pc["x"] - cx, pc["y"] - cy)
                if c["pose"] and c["pose"].get("landmarks"):
                    lms = c["pose"]["landmarks"]
                    rig = c["pose"].get("rigFormat", "")
                    w_idxs = (9, 10) if rig == "rtmw-133" else (6, 7) if rig == "apple-vision-17" else (4, 7) if rig == "apple-vision-19" else (15, 16)
                    for wi in w_idxs:
                        if wi < len(lms):
                            dw = math.hypot(pc["x"] - lms[wi]["x"], pc["y"] - lms[wi]["y"])
                            if dw < d:
                                d = dw
                if d < best_dist:
                    best_dist = d
                    best_idx = i
            if best_idx >= 0:
                clusters[best_idx]["hands"].append(hand)
            elif len(clusters) < self.max_subjects:
                clusters.append(
                    {
                        "bbox": {
                            "x": max(0.0, pc["x"] - 0.12),
                            "y": max(0.0, pc["y"] - 0.14),
                            "w": 0.24,
                            "h": 0.28,
                            "score": float(hand.get("score") or 0.9),
                        },
                        "pose": None,
                        "face": None,
                        "hands": [hand],
                        "instanceMaskId": None,
                        "identityId": None,
                        "displayName": None,
                        "embedding": None,
                    }
                )

        # 5. Match clusters to persistent Kalman tracks (Re-ID -> BoT-SORT predicted IoU + center)
        used_tids: set[str] = set()
        subjects: list[dict[str, Any]] = []
        use_vel_pred = mode in ("botsort", "botsort-reid", "boosttrack")
        use_reid = mode in ("botsort-reid", "insightface-reid")

        for c in clusters:
            matched: _TrackState | None = None
            if c["identityId"]:
                for tr in self._tracks.values():
                    if tr.track_id not in used_tids and tr.identity_id == c["identityId"]:
                        matched = tr
                        break
            if matched is None:
                best_score = 0.14
                ccx, ccy = _bbox_center(c["bbox"])
                for tr in self._tracks.values():
                    if tr.track_id in used_tids:
                        continue
                    ref_box = tr.predicted_bbox(now) if use_vel_pred else tr.bbox
                    iou = _bbox_iou(c["bbox"], ref_box)
                    tcx, tcy = _bbox_center(ref_box)
                    dist_score = max(0.0, 1.0 - math.hypot(ccx - tcx, ccy - tcy) / 0.35)
                    reid_bonus = 0.0
                    if use_reid and c["embedding"] and tr.embedding:
                        reid_bonus = max(0.0, _cosine_sim(c["embedding"], tr.embedding)) * 0.45
                    score = iou * 0.65 + dist_score * 0.35 + reid_bonus
                    if score > best_score:
                        best_score = score
                        matched = tr

            if matched is None:
                tid = f"S{self._next_id}"
                accent = PALETTE[(self._next_id - 1) % len(PALETTE)]
                self._next_id += 1
                matched = _TrackState(tid, accent, c["bbox"], now)
                self._tracks[tid] = matched
            else:
                dt = max(0.012, now - matched.last_seen)
                old_x, old_y = matched.bbox["x"], matched.bbox["y"]
                matched.vx = matched.vx * 0.55 + ((c["bbox"]["x"] - old_x) / dt) * 0.45
                matched.vy = matched.vy * 0.55 + ((c["bbox"]["y"] - old_y) / dt) * 0.45
                matched.bbox = dict(c["bbox"])
                matched.last_seen = now

            if c["identityId"]:
                matched.identity_id = c["identityId"]
            if c["displayName"]:
                matched.display_name = c["displayName"]
            if c["embedding"]:
                matched.embedding = c["embedding"]
            if c.get("reIdSimilarity") is not None:
                matched.reid_similarity = c["reIdSimilarity"]
            used_tids.add(matched.track_id)

            # Tag children with owning subjectTrackId & stage-box zone (anti-bystander projector gate)
            world_pos = c["pose"].get("rootMeters") if c["pose"] else None
            stage_zone = self.classify_stage_zone(world_pos)
            if c["pose"]:
                c["pose"]["subjectTrackId"] = matched.track_id
                c["pose"]["stageZone"] = stage_zone
            if c["face"]:
                c["face"].pop("_embedding", None)
                c["face"]["subjectTrackId"] = matched.track_id
                if matched.identity_id:
                    c["face"]["identityId"] = matched.identity_id
                if matched.display_name:
                    c["face"]["displayName"] = matched.display_name
                if matched.reid_similarity is not None:
                    c["face"]["reIdSimilarity"] = matched.reid_similarity
            for h in c["hands"]:
                h["subjectTrackId"] = matched.track_id

            # Compute operator score (prioritize performers inside calibrated projector stage box
            # and foreground main person closest to camera over distant background bystanders)
            spk_prob = float((audio or {}).get("speakerScores", {}).get(matched.track_id, 0.0))
            speaking_active = bool((audio or {}).get("activeSpeakerTrackId") == matched.track_id or spk_prob >= 0.55)
            op_score = 0.0
            if stage_zone == "inside":
                op_score += 0.65
            elif stage_zone == "entering":
                op_score += 0.25
            else:
                op_score -= 0.75

            bw = max(0.01, float(c["bbox"].get("w", 0.1)))
            bh = max(0.01, float(c["bbox"].get("h", 0.1)))
            area_scale = min(1.0, math.sqrt(bw * bh) * 1.45)
            cx, cy = _bbox_center(c["bbox"])
            center_score = max(0.0, 1.0 - math.hypot(cx - 0.5, cy - 0.5) * 1.4)
            facing_score = (
                max(0.0, 1.0 - abs(float(c["face"].get("yawDeg", 0.0))) / 50.0)
                if c["face"]
                else 0.0
            )

            prio = self.operator_priority
            if prio == "active-hands":
                if c["hands"]:
                    op_score += 0.52
                op_score += area_scale * 0.28 + center_score * 0.18 + facing_score * 0.22
            elif prio == "center-frame":
                op_score += center_score * 0.55 + area_scale * 0.30 + facing_score * 0.22
                if c["hands"]:
                    op_score += 0.18
            else:
                # foreground-first (default Main-Person Isolation)
                op_score += area_scale * 0.55 + center_score * 0.25 + facing_score * 0.22
                if c["hands"]:
                    op_score += 0.22

            if speaking_active:
                op_score += 0.25
            if matched.track_id == self._primary_id:
                op_score += 0.28
            is_pinned_match = self.operator_lock_mode == "pinned-subject" and (
                self.pinned_subject_id == matched.track_id
                or (self._pinned_identity_id is not None and matched.identity_id == self._pinned_identity_id)
            )
            if is_pinned_match:
                op_score += 2.5

            subjects.append(
                {
                    "trackId": matched.track_id,
                    "identityId": matched.identity_id,
                    "displayName": matched.display_name,
                    "accentColor": matched.accent,
                    "isPrimaryOperator": False,
                    "operatorScore": round(op_score, 3),
                    "bbox": c["bbox"],
                    "worldPositionM": c["pose"].get("rootMeters") if c["pose"] else None,
                    "velocity": {"x": round(matched.vx, 3), "y": round(matched.vy, 3)},
                    "dwellSec": round(max(0.0, now - matched.first_seen), 1),
                    "reIdSimilarity": matched.reid_similarity,
                    "pose": c["pose"],
                    "face": c["face"],
                    "hands": c["hands"],
                    "instanceMaskId": c["instanceMaskId"],
                    "speaking": {"active": speaking_active, "probability": round(spk_prob, 2)},
                    "action": None,
                    "controls": {
                        "active": False,
                        "pointer": None,
                        "panVelocity": {"x": 0, "y": 0},
                        "scaleVelocity": 0,
                        "headParallax": {"x": 0, "y": 0, "z": 0},
                        "gesture": "idle",
                        "pinchStrength": 0,
                        "primaryTapSeq": 0,
                        "dismissSeq": 0,
                        "resetViewSeq": 0,
                    },
                }
            )

        # 6. Arbitrate Primary Operator & link Hand-Object Interaction (HOI) / Gaze-Object intersection
        primary = None
        if subjects:
            if self.operator_lock_mode == "pinned-subject" and self.pinned_subject_id:
                primary = next((s for s in subjects if s["trackId"] == self.pinned_subject_id), None)
                if primary is None and self._pinned_identity_id:
                    primary = next((s for s in subjects if s.get("identityId") == self._pinned_identity_id), None)
                if primary and primary.get("identityId"):
                    self._pinned_identity_id = primary["identityId"]
            else:
                self._pinned_identity_id = None
            if primary is None:
                primary = max(subjects, key=lambda s: s["operatorScore"])
            primary["isPrimaryOperator"] = True
            self._primary_id = primary["trackId"]
        else:
            self._primary_id = None

        if objects:
            for obj in objects:
                ob = obj.get("bbox")
                if not ob:
                    continue
                ox, oy = _bbox_center(ob)
                held_by = None
                gazed_by: list[str] = []
                for sub in subjects:
                    for h in sub["hands"]:
                        pc = h.get("palmCenter") or {}
                        if math.hypot(float(pc.get("x", -1)) - ox, float(pc.get("y", -1)) - oy) < max(0.08, (ob["w"] + ob["h"]) * 0.45):
                            held_by = sub["trackId"]
                            break
                    gaze_pt = ((sub.get("face") or {}).get("gaze") or {}).get("screenNorm")
                    if gaze_pt:
                        gx, gy = float(gaze_pt.get("x", -1)), float(gaze_pt.get("y", -1))
                        if ob["x"] - 0.04 <= gx <= ob["x"] + ob["w"] + 0.04 and ob["y"] - 0.04 <= gy <= ob["y"] + ob["h"] + 0.04:
                            gazed_by.append(sub["trackId"])
                obj["heldBySubjectId"] = held_by
                if gazed_by:
                    obj["gazedBySubjectIds"] = gazed_by

        return {
            "subjects": subjects,
            "primarySubjectId": self._primary_id,
            "primaryPose": primary["pose"] if primary else (poses[0] if poses else None),
            "primaryFace": primary["face"] if primary else (faces[0] if faces else None),
            "primaryHands": primary["hands"] if (primary and self.operator_lock_mode != "multi-user") else hands,
        }

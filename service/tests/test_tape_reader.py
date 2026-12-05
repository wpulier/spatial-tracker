"""Unit tests for Python `engine_tape.jsonl(.gz)` delta & `$tape`-tag decoder."""
from __future__ import annotations

import gzip
import json
import math
from pathlib import Path
import sys
import tempfile
import unittest

SERVICE_DIR = Path(__file__).resolve().parent.parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from trainer.tape_reader import from_tape_data, iter_engine_tape_frames


class EngineTapeReaderTests(unittest.TestCase):
    def test_from_tape_data_decodes_all_special_tags(self) -> None:
        self.assertIsNone(from_tape_data({"$tape": "u"}))
        self.assertTrue(math.isnan(from_tape_data({"$tape": "n", "v": "NaN"})))
        self.assertEqual(from_tape_data({"$tape": "n", "v": "Infinity"}), math.inf)
        self.assertEqual(from_tape_data({"$tape": "n", "v": "-Infinity"}), -math.inf)
        self.assertEqual(from_tape_data({"$tape": "ta", "c": "Float32Array", "d": [1.5, -2.5]}), [1.5, -2.5])
        self.assertEqual(from_tape_data({"$tape": "map", "d": [["a", 1], ["b", 2]]}), [["a", 1], ["b", 2]])
        self.assertEqual(from_tape_data({"$tape": "set", "d": ["x", "y"]}), ["x", "y"])
        self.assertEqual(from_tape_data({"$tape": "o", "c": "Box", "f": {"x": 3}}), {"x": 3})

    def test_reconstructs_delta_frames_from_jsonl_and_gzip(self) -> None:
        lines = [
            json.dumps({"k": "tape", "format": "spatial-engine-tape", "v": 1, "meta": {}}),
            json.dumps(
                {
                    "k": "u",
                    "i": 0,
                    "t": 0.0,
                    "a": {
                        "timestampMs": 1000,
                        "hands": [{"id": "h0", "landmarks": [{"x": 0.5, "y": 0.5, "z": 0.0}]}],
                        "pose": {"$tape": "u"},
                        "aspectRatio": 1.777,
                    },
                    "h": "aaaaaaaa",
                }
            ),
            # Frame 1 keeps aspectRatio unchanged, updates timestampMs and removes pose
            json.dumps(
                {
                    "k": "u",
                    "i": 1,
                    "t": 0.033,
                    "a": {
                        "timestampMs": 1033,
                        "hands": [{"id": "h0", "landmarks": [{"x": 0.55, "y": 0.48, "z": -0.01}]}],
                    },
                    "d": ["pose"],
                    "h": "bbbbbbbb",
                }
            ),
        ]
        raw_text = "\n".join(lines) + "\n"

        with tempfile.TemporaryDirectory() as td:
            plain = Path(td) / "engine_tape.jsonl"
            plain.write_text(raw_text, encoding="utf-8")
            gz = Path(td) / "engine_tape.jsonl.gz"
            with gzip.open(gz, "wt", encoding="utf-8") as gf:
                gf.write(raw_text)

            for p in (plain, gz):
                frames = list(iter_engine_tape_frames(p))
                self.assertEqual(len(frames), 2)
                self.assertEqual(frames[0]["timestampMs"], 1000.0)
                self.assertAlmostEqual(frames[0]["aspectRatio"], 1.777, places=3)
                self.assertEqual(frames[1]["timestampMs"], 1033.0)
                self.assertAlmostEqual(frames[1]["aspectRatio"], 1.777, places=3)
                self.assertNotIn("pose", frames[1])
                self.assertAlmostEqual(frames[1]["hands"][0]["landmarks"][0]["x"], 0.55, places=4)


if __name__ == "__main__":
    unittest.main()

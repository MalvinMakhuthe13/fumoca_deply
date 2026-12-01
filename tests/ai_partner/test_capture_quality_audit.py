"""Regression tests for the read-only FUMOCA capture-quality audit."""
from __future__ import annotations

import importlib.util
import tempfile
import unittest
from pathlib import Path

MODULE_PATH = (
    Path(__file__).resolve().parents[2]
    / "engine-next" / "reconstruction" / "ai_partner"
    / "capture_quality_audit.py"
)
SPEC = importlib.util.spec_from_file_location("capture_quality_audit", MODULE_PATH)
AUDIT = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(AUDIT)


class ColmapTextParserTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def write(self, name: str, content: str) -> Path:
        path = self.root / name
        path.write_text(content, encoding="utf-8")
        return path

    def test_parse_images_preserves_empty_observation_line(self):
        path = self.write(
            "images.txt",
            "# Image list\n"
            "1 1 0 0 0 0 0 0 7 first image.jpg\n"
            "\n"
            "2 1 0 0 0 1 0 0 7 second.jpg\n"
            "10 20 42\n",
        )
        rows = AUDIT.parse_images(path)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["name"], "first image.jpg")
        self.assertEqual(rows[0]["registered_points"], [])
        self.assertEqual(rows[1]["registered_points"], [42])
        self.assertEqual(rows[1]["observations"], [(10.0, 20.0, 42)])

    def test_parse_cameras_extracts_focal_length_for_pinhole_models(self):
        path = self.write(
            "cameras.txt",
            "# Camera list\n"
            "7 PINHOLE 1920 1080 1200 1180 960 540\n"
            "8 SIMPLE_RADIAL 1280 720 900 640 360 0.01\n",
        )
        cameras = AUDIT.parse_cameras(path)
        self.assertEqual(cameras[7]["focal_px"], 1190)
        self.assertEqual(cameras[8]["focal_px"], 900)

    def test_parse_points3d_reads_error_and_track(self):
        path = self.write(
            "points3D.txt",
            "# 3D point list\n"
            "42 1.0 2.0 3.0 255 128 0 0.75 1 4 2 9\n",
        )
        points = AUDIT.parse_points3d(path)
        self.assertEqual(points[0]["point_id"], 42)
        self.assertEqual(points[0]["error"], 0.75)
        self.assertEqual(points[0]["track"], [(1, 4), (2, 9)])

    def test_colmap_pose_and_projection_helpers(self):
        identity = AUDIT._qvec_to_rotation([1.0, 0.0, 0.0, 0.0])
        self.assertEqual(identity, [
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
        ])
        self.assertEqual(
            AUDIT._camera_center([1.0, 0.0, 0.0, 0.0], [1.0, 2.0, 3.0]),
            [-1.0, -2.0, -3.0],
        )
        intrinsics = AUDIT._parse_projection_intrinsics({
            "model": "PINHOLE", "params": [100.0, 110.0, 50.0, 40.0]
        })
        self.assertEqual(intrinsics, (100.0, 110.0, 50.0, 40.0))

    def test_percentile_interpolates(self):
        self.assertAlmostEqual(AUDIT._percentile([0.0, 10.0], 0.25), 2.5)

    def test_build_report_matches_source_images_to_registered_colmap_images(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow is required for the image-metric integration test")

        images_dir = self.root / "images"
        sparse_dir = self.root / "sparse"
        images_dir.mkdir()
        sparse_dir.mkdir()
        Image.new("RGB", (32, 24), (120, 80, 40)).save(images_dir / "one.png")
        Image.new("RGB", (32, 24), (40, 80, 120)).save(images_dir / "two.png")

        (sparse_dir / "cameras.txt").write_text(
            "1 PINHOLE 32 24 30 30 16 12\n", encoding="utf-8"
        )
        (sparse_dir / "images.txt").write_text(
            "1 1 0 0 0 0 0 0 1 one.png\n"
            "16 12 42\n"
            "2 1 0 0 0 -1 0 0 1 two.png\n"
            "13 12 42\n",
            encoding="utf-8",
        )
        (sparse_dir / "points3D.txt").write_text(
            "42 0 0 10 255 0 0 0.0 1 0 2 0\n", encoding="utf-8"
        )

        report = AUDIT.build_report(images_dir, sparse_dir)
        self.assertEqual(report["summary"]["source_image_count"], 2)
        self.assertEqual(report["summary"]["registered_image_count"], 2)
        self.assertEqual(report["summary"]["registered_fraction"], 1.0)
        self.assertEqual(report["image_registration"]["source_images_not_registered"], [])
        self.assertEqual(report["image_registration"]["registered_images_missing_from_capture_folder"], [])
        computed = report["colmap_sparse"]["computed_reprojection_error_px"]
        self.assertEqual(computed["observation_count"], 2)
        self.assertAlmostEqual(computed["median"], 0.0, places=6)
        self.assertEqual(computed["behind_camera_observation_count"], 0)
        angles = report["colmap_sparse"]["triangulation_angle_degrees"]
        self.assertEqual(angles["point_count_with_two_or_more_views"], 1)
        self.assertGreater(angles["median_max_angle"], 0.0)
        self.assertFalse(report["policy"]["automatic_deletion"])
        self.assertFalse(report["policy"]["automatic_retraining"])

    def test_missing_sparse_file_fails_clearly(self):
        with self.assertRaises(FileNotFoundError):
            AUDIT.parse_cameras(self.root / "missing.txt")


if __name__ == "__main__":
    unittest.main()

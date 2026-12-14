# Distribution boundaries

The Apache-2.0 license covers the original Spatial Tracker code and synthetic examples in this release. It does not relicense dependencies, pretrained weights, hosted assets, datasets or recordings. Contributors must identify separately licensed material and document redistribution rights.

## Web package

The build externalizes @mediapipe/tasks-vision 0.10.17 (Apache-2.0). The web package does not include pretrained weights or the WASM binaries. The gallery bundles the MediaPipe JavaScript dependency and carries the Apache license and notices. [MediaPipe source and license](https://github.com/google-ai-edge/mediapipe/blob/master/LICENSE). The default browser loader retrieves the pinned WASM runtime from jsDelivr and hand, face or holistic task assets from Google's MediaPipe storage. Inspect the model cards before use or redistribution. Managed installations can override asset URLs with TrackerOptions.assets.

- [Hand landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker)
- [Face landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker)
- [Holistic landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/holistic_landmarker)

## Full SDK and Hub

The existing Studio and local Hub have additional optional dependencies. Review package.json, service/requirements*.txt and the upstream sources in service/scripts/fetch_models.py before installing or distributing them. In particular, review Ultralytics and InsightFace terms for your use case. No local Hub model cache or QA footage is part of the web artifact. A manifest entry describes a capability, not a grant of model rights.

## Release review

Check the contents of the packed archive and the gallery build on every release. Verify ownership of contributed code, applicable attribution and permission for any media. Do not publish private recordings, landmark traces, screens or credentials as fixtures.
